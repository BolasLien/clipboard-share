import { DurableObject } from "cloudflare:workers";
import { TokenBucketLimiter } from "./rate-limit";
import {
  type DeviceType,
  validateClientSignalMessage,
} from "./security";

export const MAX_PEERS_PER_ROOM = 4;
export const ROOM_TTL_MS = 15 * 60 * 1000; // 15 分鐘
export const EMPTY_ROOM_CLEANUP_MS = 60 * 1000; // 無人後 60 秒清理
export const PEER_MSG_CAPACITY = 40;
export const PEER_MSG_REFILL_PER_SEC = 20;
export const IP_CONN_CAPACITY = 20;
export const IP_CONN_REFILL_PER_SEC = 0.5; // 約每分鐘 30 次

export interface PeerAttachment {
  peerId: string;
  deviceType: DeviceType;
  deviceLabel: string;
  joinedAt: number;
}

interface RoomStateRecord {
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
}

function generatePeerId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface SignalingEnv {
  ROOM_DO: DurableObjectNamespace<SignalingRoom>;
  ASSETS: Fetcher;
  // 邊緣層全域 per-IP WebSocket Upgrade 速率限制（NX-268，見 wrangler.jsonc ratelimits）
  WS_UPGRADE_LIMITER: RateLimit;
}

/**
 * 單一房間的 WebRTC Signaling Durable Object。
 * 僅負責一次性房間配對與 SDP / ICE 交換，絕不接收也不儲存任何剪貼簿內容。
 */
export class SignalingRoom extends DurableObject<SignalingEnv> {
  private readonly msgLimiter = new TokenBucketLimiter({
    capacity: PEER_MSG_CAPACITY,
    refillPerSecond: PEER_MSG_REFILL_PER_SEC,
  });

  private readonly connLimiter = new TokenBucketLimiter({
    capacity: IP_CONN_CAPACITY,
    refillPerSecond: IP_CONN_REFILL_PER_SEC,
  });

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json(
        { error: "upgrade_required", message: "Expected WebSocket upgrade" },
        { status: 426 }
      );
    }

    const now = Date.now();
    const clientIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
      "local";

    if (!this.connLimiter.consume(clientIp, now, 1)) {
      return Response.json(
        { error: "rate_limited", message: "Too many connection attempts" },
        { status: 429, headers: { "Retry-After": "10" } }
      );
    }

    let state = await this.ctx.storage.get<RoomStateRecord>("room");
    if (state && (state.revoked || now >= state.expiresAt)) {
      await this.expireRoom("room_expired");
      return Response.json(
        { error: "room_expired", message: "Room has expired or been rotated" },
        { status: 410 }
      );
    }

    const activeSockets = this.ctx.getWebSockets();
    if (activeSockets.length >= MAX_PEERS_PER_ROOM) {
      return Response.json(
        { error: "room_full", message: "Room reached maximum peer capacity" },
        { status: 429 }
      );
    }

    if (!state) {
      state = {
        createdAt: now,
        expiresAt: now + ROOM_TTL_MS,
        revoked: false,
      };
      await this.ctx.storage.put("room", state);
      await this.ctx.storage.setAlarm(state.expiresAt);
    } else {
      // 有裝置連入時確保 alarm 設在 expiresAt
      await this.ctx.storage.setAlarm(state.expiresAt);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const peerId = generatePeerId();
    const attachment: PeerAttachment = {
      peerId,
      deviceType: "desktop",
      deviceLabel: "裝置",
      joinedAt: now,
    };

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);

    const existingPeers = activeSockets
      .map((ws) => this.readAttachment(ws))
      .filter((p): p is PeerAttachment => p !== null);

    this.safeSend(server, {
      type: "welcome",
      peerId,
      peers: existingPeers,
      expiresAt: state.expiresAt,
      maxPeers: MAX_PEERS_PER_ROOM,
    });

    this.broadcastExcept(server, {
      type: "peer-joined",
      peer: attachment,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    const sender = this.readAttachment(ws);
    if (!sender) {
      ws.close(1008, "unauthorized");
      return;
    }

    if (typeof message !== "string") {
      this.safeSend(ws, {
        type: "error",
        code: "binary_not_allowed",
        message: "Signaling only accepts UTF-8 JSON control frames",
      });
      return;
    }

    if (!this.msgLimiter.consume(sender.peerId)) {
      this.safeSend(ws, {
        type: "error",
        code: "rate_limited",
        message: "Too many signaling messages",
      });
      ws.close(4008, "rate_limited");
      this.msgLimiter.delete(sender.peerId);
      return;
    }

    const state = await this.ctx.storage.get<RoomStateRecord>("room");
    if (!state || state.revoked || Date.now() >= state.expiresAt) {
      await this.expireRoom("room_expired");
      return;
    }

    const validated = validateClientSignalMessage(message);
    if (!validated.ok) {
      this.safeSend(ws, {
        type: "error",
        code: validated.code,
        message: validated.reason,
      });
      return;
    }

    const msg = validated.value;
    switch (msg.type) {
      case "ping": {
        this.safeSend(ws, { type: "pong", ts: Date.now() });
        return;
      }

      case "hello": {
        const updated: PeerAttachment = {
          ...sender,
          deviceType: msg.deviceType,
          deviceLabel: msg.deviceLabel,
        };
        ws.serializeAttachment(updated);
        this.broadcastExcept(ws, {
          type: "peer-updated",
          peer: updated,
        });
        return;
      }

      case "rotate": {
        await this.ctx.storage.put<RoomStateRecord>("room", {
          ...state,
          revoked: true,
        });
        this.broadcastAll({
          type: "room-rotated",
          by: sender.peerId,
        });
        for (const sock of this.ctx.getWebSockets()) {
          try {
            sock.close(4001, "room_rotated");
          } catch {
            // ignore
          }
        }
        this.msgLimiter.clear();
        // 保留 revoked 狀態直到原定過期時間，防止舊碼被重複啟用
        await this.ctx.storage.setAlarm(state.expiresAt);
        return;
      }

      case "offer":
      case "answer": {
        const target = this.findSocketByPeerId(msg.to);
        if (!target) {
          this.safeSend(ws, {
            type: "error",
            code: "peer_not_found",
            message: "Target peer is not connected",
          });
          return;
        }
        this.safeSend(target, {
          type: msg.type,
          from: sender.peerId,
          sdp: msg.sdp,
          ...(msg.authTag ? { authTag: msg.authTag } : {}),
        });
        return;
      }

      case "ice": {
        const target = this.findSocketByPeerId(msg.to);
        if (!target) return;
        this.safeSend(target, {
          type: "ice",
          from: sender.peerId,
          candidate: msg.candidate,
        });
        return;
      }
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handlePeerDisconnect(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handlePeerDisconnect(ws);
  }

  override async alarm(): Promise<void> {
    await this.expireRoom("room_expired");
  }

  private async handlePeerDisconnect(ws: WebSocket): Promise<void> {
    const peer = this.readAttachment(ws);
    if (peer) {
      this.msgLimiter.delete(peer.peerId);
      this.broadcastExcept(ws, {
        type: "peer-left",
        peerId: peer.peerId,
      });
    }

    const remaining = this.ctx
      .getWebSockets()
      .filter((sock) => sock !== ws && sock.readyState === WebSocket.OPEN);

    if (remaining.length === 0) {
      const state = await this.ctx.storage.get<RoomStateRecord>("room");
      if (state && !state.revoked) {
        const cleanupAt = Math.min(state.expiresAt, Date.now() + EMPTY_ROOM_CLEANUP_MS);
        await this.ctx.storage.setAlarm(cleanupAt);
      }
    }
  }

  private async expireRoom(reason: string): Promise<void> {
    for (const sock of this.ctx.getWebSockets()) {
      this.safeSend(sock, { type: "room-expired", reason });
      try {
        sock.close(4000, reason);
      } catch {
        // ignore
      }
    }
    this.msgLimiter.clear();
    await this.ctx.storage.deleteAll();
  }

  private readAttachment(ws: WebSocket): PeerAttachment | null {
    try {
      const att = ws.deserializeAttachment() as PeerAttachment | null;
      return att && typeof att.peerId === "string" ? att : null;
    } catch {
      return null;
    }
  }

  private findSocketByPeerId(peerId: string): WebSocket | null {
    for (const sock of this.ctx.getWebSockets()) {
      const att = this.readAttachment(sock);
      if (att?.peerId === peerId) return sock;
    }
    return null;
  }

  private broadcastExcept(exceptWs: WebSocket, payload: unknown): void {
    const encoded = JSON.stringify(payload);
    for (const sock of this.ctx.getWebSockets()) {
      if (sock === exceptWs) continue;
      try {
        sock.send(encoded);
      } catch {
        // ignore broken socket
      }
    }
  }

  private broadcastAll(payload: unknown): void {
    const encoded = JSON.stringify(payload);
    for (const sock of this.ctx.getWebSockets()) {
      try {
        sock.send(encoded);
      } catch {
        // ignore broken socket
      }
    }
  }

  private safeSend(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }
}
