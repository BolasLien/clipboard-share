// WebRTC P2P Mesh 連線管理（純點對點、無 TURN、SDP DTLS Fingerprint HMAC 驗證）
import {
  ALLOWED_IMAGE_MIMES,
  IMAGE_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_BYTES,
  PROTOCOL_VERSION,
  decodeImageChunk,
  encodeImageChunk,
  generateTransferId,
  sanitizeFileName,
  validateImageBuffer,
} from "./protocol.js";
import {
  deriveRoomId,
  signSdpFingerprint,
  verifySdpFingerprint,
} from "./room.js";

const STUN_SERVERS = [{ urls: "stun:stun.cloudflare.com:3478" }];
const ICE_CONNECT_TIMEOUT_MS = 12000;
const PING_INTERVAL_MS = 25000;
const BUFFER_HIGH_WATERMARK = 256 * 1024;
const BUFFER_LOW_WATERMARK = 64 * 1024;
const MAX_PENDING_INCOMING_IMAGES = 6;

export class RtcMeshClient {
  constructor(callbacks) {
    this.cb = callbacks;
    this.roomCode = null;
    this.roomId = null;
    this.selfPeerId = null;
    this.deviceType = callbacks.deviceType || "desktop";
    this.deviceLabel = callbacks.deviceLabel || (this.deviceType === "phone" ? "這支手機" : "這台電腦");
    this.ws = null;
    this.pingTimer = null;
    this.peers = new Map(); // peerId -> PeerEntry
    this.incomingImages = new Map(); // transferId -> { peerId, meta, chunks, receivedBytes, receivedCount }
    this.closed = false;
  }

  async connect(roomCode) {
    this.disconnect({ silent: true });
    this.closed = false;
    this.roomCode = roomCode;
    this.roomId = await deriveRoomId(roomCode);

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${location.host}/ws/room/${this.roomId}`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.sendSignal({
        type: "hello",
        deviceType: this.deviceType,
        deviceLabel: this.deviceLabel,
      });
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.sendSignal({ type: "ping" });
        }
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener("message", (event) => {
      if (this.ws !== ws || typeof event.data !== "string") return;
      this.handleSignalMessage(event.data).catch(() => {
        this.cb.onError?.("連線訊號處理發生錯誤");
      });
    });

    ws.addEventListener("close", (event) => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.closed) return;

      if (event.code === 4000) {
        this.cb.onRoomClosed?.("expired", "房間已過期，請換一個新房間");
      } else if (event.code === 4001) {
        this.cb.onRoomClosed?.("rotated", "另一台裝置已換新房間，這次連線已結束");
      } else if (event.code === 4008) {
        this.cb.onRoomClosed?.("rate_limited", "操作太頻繁，請稍後再試");
      } else if (this.getOpenPeers().length === 0) {
        this.cb.onSignalingError?.("無法連上配對伺服器，請檢查網路後重試");
      }
    });

    ws.addEventListener("error", () => {
      // close 事件會接著觸發處理
    });
  }

  rotateRoom() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSignal({ type: "rotate" });
    }
    this.disconnect({ silent: true });
  }

  disconnect({ silent = false } = {}) {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.pingTimer = null;

    for (const entry of this.peers.values()) {
      clearTimeout(entry.connectTimer);
      try { entry.dc?.close(); } catch {}
      try { entry.pc?.close(); } catch {}
    }
    this.peers.clear();
    this.incomingImages.clear();

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try { sock.close(1000, "client_disconnect"); } catch {}
    }

    if (!silent) {
      this.cb.onPeersChanged?.([]);
    }
  }

  getOpenPeers() {
    const out = [];
    for (const entry of this.peers.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        out.push({
          peerId: entry.peerId,
          deviceType: entry.deviceType,
          deviceLabel: entry.deviceLabel,
        });
      }
    }
    return out;
  }

  async sendText(text) {
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes === 0 || bytes > MAX_TEXT_BYTES) {
      throw new Error("文字超過 256 KB 上限");
    }
    const openEntries = this.getOpenEntries();
    if (openEntries.length === 0) {
      throw new Error("尚未連線到其他裝置");
    }
    const id = generateTransferId();
    const payload = JSON.stringify({
      v: PROTOCOL_VERSION,
      type: "text",
      id,
      text,
      sentAt: Date.now(),
    });
    for (const entry of openEntries) {
      entry.dc.send(payload);
    }
    return { id };
  }

  async sendImage(file, meta = {}) {
    const openEntries = this.getOpenEntries();
    if (openEntries.length === 0) {
      throw new Error("尚未連線到其他裝置");
    }
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const check = validateImageBuffer(bytes, file.type);
    if (!check.ok) {
      throw new Error(check.reason);
    }

    const id = generateTransferId();
    const totalChunks = Math.ceil(bytes.byteLength / IMAGE_CHUNK_BYTES);
    const safeName = sanitizeFileName(file.name, "貼上的圖片.png");
    const headerMsg = JSON.stringify({
      v: PROTOCOL_VERSION,
      type: "img-meta",
      id,
      name: safeName,
      mime: check.mime,
      size: bytes.byteLength,
      totalChunks,
      width: meta.width || 0,
      height: meta.height || 0,
      sentAt: Date.now(),
    });
    const endMsg = JSON.stringify({
      v: PROTOCOL_VERSION,
      type: "img-end",
      id,
    });

    await Promise.all(
      openEntries.map(async (entry) => {
        const dc = entry.dc;
        dc.send(headerMsg);
        for (let i = 0; i < totalChunks; i++) {
          if (dc.readyState !== "open") return;
          if (dc.bufferedAmount > BUFFER_HIGH_WATERMARK) {
            await waitForBufferDrain(dc);
          }
          const slice = bytes.subarray(i * IMAGE_CHUNK_BYTES, (i + 1) * IMAGE_CHUNK_BYTES);
          dc.send(encodeImageChunk(id, i, slice));
        }
        if (dc.readyState === "open") {
          dc.send(endMsg);
        }
      })
    );

    return { id, mime: check.mime, size: bytes.byteLength, name: safeName };
  }

  getOpenEntries() {
    return [...this.peers.values()].filter(
      (e) => e.dc && e.dc.readyState === "open"
    );
  }

  sendSignal(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  async handleSignalMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case "welcome": {
        this.selfPeerId = msg.peerId;
        this.cb.onRoomReady?.({ peerId: msg.peerId, expiresAt: msg.expiresAt });
        if (Array.isArray(msg.peers) && msg.peers.length > 0) {
          this.cb.onConnecting?.();
          for (const p of msg.peers) {
            await this.ensurePeer(p);
          }
        }
        return;
      }

      case "peer-joined": {
        if (!msg.peer || msg.peer.peerId === this.selfPeerId) return;
        this.cb.onConnecting?.();
        await this.ensurePeer(msg.peer);
        return;
      }

      case "peer-updated": {
        const entry = this.peers.get(msg.peer?.peerId);
        if (entry) {
          entry.deviceType = msg.peer.deviceType || entry.deviceType;
          entry.deviceLabel = msg.peer.deviceLabel || entry.deviceLabel;
          this.cb.onPeersChanged?.(this.getOpenPeers());
        }
        return;
      }

      case "peer-left": {
        this.removePeer(msg.peerId);
        return;
      }

      case "offer": {
        await this.handleOffer(msg);
        return;
      }

      case "answer": {
        await this.handleAnswer(msg);
        return;
      }

      case "ice": {
        await this.handleIce(msg);
        return;
      }

      case "room-rotated": {
        this.cb.onRoomClosed?.("rotated", "另一台裝置已換新房間，這次連線已結束");
        this.disconnect({ silent: true });
        return;
      }

      case "room-expired": {
        this.cb.onRoomClosed?.("expired", "房間已過期，請換一個新房間");
        this.disconnect({ silent: true });
        return;
      }

      case "error": {
        if (msg.code === "room_full") {
          this.cb.onError?.("房間已達上限（最多 4 台裝置）");
        }
        return;
      }
    }
  }

  async ensurePeer(peerMeta) {
    if (this.peers.has(peerMeta.peerId)) return this.peers.get(peerMeta.peerId);

    const pc = new RTCPeerConnection({
      iceServers: STUN_SERVERS,
      iceTransportPolicy: "all",
    });

    const isInitiator = this.selfPeerId < peerMeta.peerId;
    const entry = {
      peerId: peerMeta.peerId,
      deviceType: peerMeta.deviceType || "desktop",
      deviceLabel: peerMeta.deviceLabel || (peerMeta.deviceType === "phone" ? "手機" : "電腦"),
      pc,
      dc: null,
      pendingIce: [],
      remoteDescSet: false,
      connectTimer: null,
    };
    this.peers.set(peerMeta.peerId, entry);

    entry.connectTimer = setTimeout(() => {
      if (entry.dc?.readyState !== "open") {
        this.removePeer(entry.peerId);
        if (this.getOpenPeers().length === 0) {
          this.cb.onConnectionFailed?.("無法建立點對點連線（可能受網路或防火牆阻擋）");
        }
      }
    }, ICE_CONNECT_TIMEOUT_MS);

    pc.addEventListener("icecandidate", (event) => {
      if (event.candidate) {
        this.sendSignal({
          type: "ice",
          to: entry.peerId,
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
            usernameFragment: event.candidate.usernameFragment ?? null,
          },
        });
      }
    });

    pc.addEventListener("iceconnectionstatechange", () => {
      const st = pc.iceConnectionState;
      if (st === "failed") {
        this.removePeer(entry.peerId);
        if (this.getOpenPeers().length === 0) {
          this.cb.onConnectionFailed?.("網路不允許點對點直連");
        }
      } else if (st === "closed") {
        this.removePeer(entry.peerId);
      }
    });

    pc.addEventListener("datachannel", (event) => {
      this.attachDataChannel(entry, event.channel);
    });

    if (isInitiator) {
      const dc = pc.createDataChannel("clipboard", { ordered: true });
      this.attachDataChannel(entry, dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const authTag = await signSdpFingerprint(this.roomCode, offer.sdp);
      this.sendSignal({
        type: "offer",
        to: entry.peerId,
        sdp: offer.sdp,
        ...(authTag ? { authTag } : {}),
      });
    }

    return entry;
  }

  attachDataChannel(entry, dc) {
    entry.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = BUFFER_LOW_WATERMARK;

    dc.addEventListener("open", () => {
      clearTimeout(entry.connectTimer);
      entry.connectTimer = null;
      this.cb.onPeersChanged?.(this.getOpenPeers());
    });

    dc.addEventListener("close", () => {
      this.removePeer(entry.peerId);
    });

    dc.addEventListener("message", (event) => {
      this.handleDataChannelMessage(entry, event.data);
    });
  }

  async handleOffer(msg) {
    const valid = await verifySdpFingerprint(this.roomCode, msg.sdp, msg.authTag);
    if (!valid) {
      this.cb.onError?.("配對金鑰驗證失敗，已拒絕可疑連線");
      this.removePeer(msg.from);
      return;
    }

    const entry = await this.ensurePeer({ peerId: msg.from, deviceType: "desktop", deviceLabel: "裝置" });
    await entry.pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
    entry.remoteDescSet = true;
    await this.flushPendingIce(entry);

    const answer = await entry.pc.createAnswer();
    await entry.pc.setLocalDescription(answer);
    const authTag = await signSdpFingerprint(this.roomCode, answer.sdp);
    this.sendSignal({
      type: "answer",
      to: entry.peerId,
      sdp: answer.sdp,
      ...(authTag ? { authTag } : {}),
    });
  }

  async handleAnswer(msg) {
    const entry = this.peers.get(msg.from);
    if (!entry) return;
    const valid = await verifySdpFingerprint(this.roomCode, msg.sdp, msg.authTag);
    if (!valid) {
      this.cb.onError?.("配對金鑰驗證失敗，已拒絕可疑連線");
      this.removePeer(msg.from);
      return;
    }
    await entry.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
    entry.remoteDescSet = true;
    await this.flushPendingIce(entry);
  }

  async handleIce(msg) {
    const entry = this.peers.get(msg.from);
    if (!entry || !msg.candidate) return;
    if (!entry.remoteDescSet) {
      entry.pendingIce.push(msg.candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(msg.candidate);
    } catch {
      // ignore benign race candidates
    }
  }

  async flushPendingIce(entry) {
    while (entry.pendingIce.length > 0) {
      const c = entry.pendingIce.shift();
      try {
        await entry.pc.addIceCandidate(c);
      } catch {
        // ignore
      }
    }
  }

  removePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    clearTimeout(entry.connectTimer);
    this.peers.delete(peerId);
    try { entry.dc?.close(); } catch {}
    try { entry.pc?.close(); } catch {}

    // 清理該 peer 未完成的圖片暫存
    for (const [id, inc] of this.incomingImages) {
      if (inc.peerId === peerId) this.incomingImages.delete(id);
    }

    this.cb.onPeersChanged?.(this.getOpenPeers());
  }

  handleDataChannelMessage(entry, data) {
    if (typeof data === "string") {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (!msg || msg.v !== PROTOCOL_VERSION) return;

      if (msg.type === "ack" && typeof msg.id === "string") {
        this.cb.onAck?.(msg.id, entry.peerId);
        return;
      }

      if (msg.type === "text" && typeof msg.text === "string" && typeof msg.id === "string") {
        const len = new TextEncoder().encode(msg.text).byteLength;
        if (len === 0 || len > MAX_TEXT_BYTES) return;
        this.cb.onTextReceived?.({
          id: msg.id,
          fromPeerId: entry.peerId,
          fromLabel: entry.deviceLabel,
          text: msg.text,
          sentAt: msg.sentAt || Date.now(),
        });
        this.sendAck(entry, msg.id);
        return;
      }

      if (msg.type === "img-meta") {
        if (
          typeof msg.id !== "string" ||
          !/^[a-f0-9]{16}$/.test(msg.id) ||
          !ALLOWED_IMAGE_MIMES.has(msg.mime) ||
          typeof msg.size !== "number" ||
          msg.size <= 0 ||
          msg.size > MAX_IMAGE_BYTES ||
          typeof msg.totalChunks !== "number" ||
          msg.totalChunks <= 0 ||
          msg.totalChunks > Math.ceil(MAX_IMAGE_BYTES / IMAGE_CHUNK_BYTES) + 1
        ) {
          return;
        }
        if (this.incomingImages.size >= MAX_PENDING_INCOMING_IMAGES) {
          return;
        }
        this.incomingImages.set(msg.id, {
          peerId: entry.peerId,
          meta: {
            id: msg.id,
            name: sanitizeFileName(msg.name, "收到的圖片.png"),
            mime: msg.mime,
            size: msg.size,
            totalChunks: msg.totalChunks,
            width: Number.isFinite(msg.width) ? msg.width : 0,
            height: Number.isFinite(msg.height) ? msg.height : 0,
            sentAt: msg.sentAt || Date.now(),
          },
          chunks: new Array(msg.totalChunks),
          receivedBytes: 0,
          receivedCount: 0,
        });
        return;
      }

      if (msg.type === "img-end" && typeof msg.id === "string") {
        const inc = this.incomingImages.get(msg.id);
        if (!inc || inc.peerId !== entry.peerId) return;
        this.incomingImages.delete(msg.id);
        if (inc.receivedCount !== inc.meta.totalChunks || inc.receivedBytes !== inc.meta.size) {
          return;
        }
        const merged = new Uint8Array(inc.receivedBytes);
        let offset = 0;
        for (const chunk of inc.chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const check = validateImageBuffer(merged, inc.meta.mime);
        if (!check.ok) return;
        const blob = new Blob([merged], { type: check.mime });
        this.cb.onImageReceived?.({
          id: inc.meta.id,
          fromPeerId: entry.peerId,
          fromLabel: entry.deviceLabel,
          name: inc.meta.name,
          mime: check.mime,
          size: inc.meta.size,
          width: inc.meta.width,
          height: inc.meta.height,
          blob,
          sentAt: inc.meta.sentAt,
        });
        this.sendAck(entry, inc.meta.id);
        return;
      }
      return;
    }

    if (data instanceof ArrayBuffer) {
      const decoded = decodeImageChunk(data);
      if (!decoded) return;
      const inc = this.incomingImages.get(decoded.transferId);
      if (!inc || inc.peerId !== entry.peerId) return;
      if (decoded.chunkIndex >= inc.meta.totalChunks) return;
      if (inc.chunks[decoded.chunkIndex]) return;
      if (inc.receivedBytes + decoded.payload.byteLength > MAX_IMAGE_BYTES) {
        this.incomingImages.delete(decoded.transferId);
        return;
      }
      inc.chunks[decoded.chunkIndex] = decoded.payload;
      inc.receivedBytes += decoded.payload.byteLength;
      inc.receivedCount += 1;
    }
  }

  sendAck(entry, id) {
    if (entry.dc && entry.dc.readyState === "open") {
      entry.dc.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "ack", id }));
    }
  }
}

function waitForBufferDrain(dc) {
  return new Promise((resolve) => {
    const onLow = () => {
      dc.removeEventListener("bufferedamountlow", onLow);
      dc.removeEventListener("close", onLow);
      resolve();
    };
    dc.addEventListener("bufferedamountlow", onLow);
    dc.addEventListener("close", onLow);
  });
}
