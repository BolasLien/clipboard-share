import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  isValidRoomId,
  validateClientSignalMessage,
} from "../src/worker/security";
import { TokenBucketLimiter } from "../src/worker/rate-limit";

const VALID_ROOM_ID = "a".repeat(64);

describe("security validation unit tests", () => {
  it("validates roomId format strictly", () => {
    expect(isValidRoomId(VALID_ROOM_ID)).toBe(true);
    expect(isValidRoomId("short")).toBe(false);
    expect(isValidRoomId("../etc/passwd")).toBe(false);
    expect(isValidRoomId("A".repeat(64))).toBe(false);
  });

  it("rejects clipboard content or unknown fields in signaling messages", () => {
    const rejected = validateClientSignalMessage(
      JSON.stringify({ type: "clipboard", text: "secret" })
    );
    expect(rejected.ok).toBe(false);

    const extraField = validateClientSignalMessage(
      JSON.stringify({
        type: "offer",
        to: "abcdef1234567890",
        sdp: "v=0...",
        clipboard: "leak",
      })
    );
    expect(extraField.ok).toBe(false);

    const validOffer = validateClientSignalMessage(
      JSON.stringify({
        type: "offer",
        to: "abcdef1234567890",
        sdp: "v=0\r\na=fingerprint:sha-256 AA:BB",
        authTag: "b".repeat(64),
      })
    );
    expect(validOffer.ok).toBe(true);
  });

  it("enforces token bucket rate limits", () => {
    const limiter = new TokenBucketLimiter({ capacity: 3, refillPerSecond: 1 });
    expect(limiter.consume("p1", 1000)).toBe(true);
    expect(limiter.consume("p1", 1000)).toBe(true);
    expect(limiter.consume("p1", 1000)).toBe(true);
    expect(limiter.consume("p1", 1000)).toBe(false);
    expect(limiter.consume("p1", 2500)).toBe(true);
  });
});

describe("Cloudflare Worker HTTP & WebSocket Signaling integration", () => {
  it("serves health check with strict security headers", async () => {
    const res = await SELF.fetch("https://example.com/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: "scanchat-signaling",
    });
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(res.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
  });

  it("rejects cross-origin WebSocket upgrades (CSWSH protection)", async () => {
    const res = await SELF.fetch(`https://example.com/ws/room/${VALID_ROOM_ID}`, {
      headers: {
        Upgrade: "websocket",
        Origin: "https://evil.example",
      },
    });
    expect(res.status).toBe(403);
  });

  it("returns 429 once a single IP exceeds 60 WebSocket upgrades per minute across random rooms (edge rate limit)", async () => {
    const attackerIp = "203.0.113.7";
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      // 每次都用不同 roomId，模擬分散到不同 DO 的建空房攻擊
      const roomId = i.toString(16).padStart(64, "f");
      const res = await SELF.fetch(`https://example.com/ws/room/${roomId}`, {
        headers: {
          Upgrade: "websocket",
          Origin: "https://example.com",
          "CF-Connecting-IP": attackerIp,
        },
      });
      statuses.push(res.status);
      res.webSocket?.accept();
      res.webSocket?.close();
    }
    expect(statuses.slice(0, 60).every((s) => s === 101)).toBe(true);
    expect(statuses[60]).toBe(429);

    // 其他 IP 不受影響
    const other = await SELF.fetch(`https://example.com/ws/room/${"e".repeat(64)}`, {
      headers: {
        Upgrade: "websocket",
        Origin: "https://example.com",
        "CF-Connecting-IP": "198.51.100.9",
      },
    });
    expect(other.status).toBe(101);
    other.webSocket?.accept();
    other.webSocket?.close();
  });

  it("rejects invalid room IDs", async () => {
    const res = await SELF.fetch("https://example.com/ws/room/invalid-room", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://example.com",
      },
    });
    expect(res.status).toBe(400);
  });

  it("pairs two peers over WebSocket, relays SDP offer, and enforces room capacity & rotation", async () => {
    const roomId = "1".repeat(64);
    const connectPeer = async () => {
      const res = await SELF.fetch(`https://example.com/ws/room/${roomId}`, {
        headers: {
          Upgrade: "websocket",
          Origin: "https://example.com",
        },
      });
      return res;
    };

    const res1 = await connectPeer();
    expect(res1.status).toBe(101);
    const ws1 = res1.webSocket!;
    const q1 = createMessageQueue(ws1);
    ws1.accept();

    const m1 = await q1.next();
    expect(m1.type).toBe("welcome");
    const peer1Id = m1.peerId as string;

    const res2 = await connectPeer();
    expect(res2.status).toBe(101);
    const ws2 = res2.webSocket!;
    const q2 = createMessageQueue(ws2);
    ws2.accept();

    const m2 = await q2.next();
    expect(m2.type).toBe("welcome");
    expect(m2.peers).toHaveLength(1);
    const peer2Id = m2.peerId as string;

    const joinedNotice = await q1.next("peer-joined");
    expect(joinedNotice.peer.peerId).toBe(peer2Id);

    // Relay offer from peer1 to peer2
    ws1.send(
      JSON.stringify({
        type: "offer",
        to: peer2Id,
        sdp: "v=0\r\na=fingerprint:sha-256 11:22",
      })
    );
    const relayed = await q2.next("offer");
    expect(relayed.from).toBe(peer1Id);
    expect(relayed.sdp).toContain("11:22");

    // Reject clipboard payload sent to signaling server
    ws1.send(JSON.stringify({ type: "text", text: "should-not-pass" }));
    const errMsg = await q1.next("error");
    expect(errMsg.code).toBe("unsupported_type");

    // Fill up to 4 peers, 5th should be rejected with 429
    const res3 = await connectPeer();
    expect(res3.status).toBe(101);
    const ws3 = res3.webSocket!;
    ws3.accept();

    const res4 = await connectPeer();
    expect(res4.status).toBe(101);
    const ws4 = res4.webSocket!;
    ws4.accept();

    const res5 = await connectPeer();
    expect(res5.status).toBe(429);

    // Rotate room invalidates the room
    ws1.send(JSON.stringify({ type: "rotate" }));
    const rotated = await q2.next("room-rotated");
    expect(rotated.type).toBe("room-rotated");

    // Joining a rotated room returns 410 Gone
    const resAfterRotate = await connectPeer();
    expect(resAfterRotate.status).toBe(410);

    ws1.close();
    ws2.close();
    ws3.close();
    ws4.close();
  });
});

function createMessageQueue(ws: WebSocket) {
  const buffer: Array<Record<string, any>> = [];
  const waiters: Array<{
    expectedType?: string;
    resolve: (msg: Record<string, any>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  ws.addEventListener("message", (ev: MessageEvent) => {
    const parsed = JSON.parse(String(ev.data)) as Record<string, any>;
    const idx = waiters.findIndex(
      (w) => !w.expectedType || w.expectedType === parsed.type
    );
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w!.timer);
      w!.resolve(parsed);
    } else {
      buffer.push(parsed);
    }
  });

  return {
    next(expectedType?: string): Promise<Record<string, any>> {
      const idx = buffer.findIndex(
        (m) => !expectedType || m.type === expectedType
      );
      if (idx !== -1) {
        return Promise.resolve(buffer.splice(idx, 1)[0]!);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`WebSocket message timeout (${expectedType || "any"})`)),
          3000
        );
        waiters.push({ expectedType, resolve, reject, timer });
      });
    },
  };
}
