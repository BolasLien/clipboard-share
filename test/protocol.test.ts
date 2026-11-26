import { describe, expect, it } from "vitest";
import {
  decodeImageChunk,
  detectImageMimeFromBytes,
  encodeImageChunk,
  formatBytes,
  generateTransferId,
  isSafeHttpUrl,
  sanitizeFileName,
  validateImageBuffer,
} from "../public/js/protocol.js";
import {
  deriveRoomId,
  formatRoomCode,
  generateRoomCode,
  isValidRoomCode,
  signSdpFingerprint,
  verifySdpFingerprint,
} from "../public/js/room.js";

describe("room code & cryptographic helpers", () => {
  it("generates valid 12-char formatted room codes with CSPRNG", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const code = generateRoomCode();
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/);
      expect(isValidRoomCode(code)).toBe(true);
      codes.add(code);
    }
    expect(codes.size).toBe(50);
  });

  it("rejects ambiguous or short room codes", () => {
    expect(isValidRoomCode("0000-0000-0000")).toBe(false);
    expect(isValidRoomCode("OOOO-IIII-LLLL")).toBe(false);
    expect(isValidRoomCode("K7QM-2XPD")).toBe(false);
    expect(formatRoomCode("k7qm2xpd9tfr")).toBe("K7QM-2XPD-9TFR");
  });

  it("derives deterministic 64-hex roomId without exposing raw room code", async () => {
    const id1 = await deriveRoomId("K7QM-2XPD-9TFR");
    const id2 = await deriveRoomId("k7qm2xpd9tfr");
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^[a-f0-9]{64}$/);
    expect(id1).not.toContain("k7qm");
  });

  it("signs and verifies SDP DTLS fingerprint with HMAC-SHA256", async () => {
    const sdp = [
      "v=0",
      "o=- 123 2 IN IP4 127.0.0.1",
      "a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    ].join("\r\n");

    const tag = await signSdpFingerprint("K7QM-2XPD-9TFR", sdp);
    expect(tag).toMatch(/^[a-f0-9]{64}$/);
    expect(await verifySdpFingerprint("K7QM-2XPD-9TFR", sdp, tag)).toBe(true);
    expect(await verifySdpFingerprint("XXXX-YYYY-ZZZZ", sdp, tag)).toBe(false);

    const tamperedSdp = sdp.replace("AA:BB", "99:99");
    expect(await verifySdpFingerprint("K7QM-2XPD-9TFR", tamperedSdp, tag)).toBe(false);
  });
});

describe("protocol validation & chunking", () => {
  it("allows only http/https links and blocks javascript/data URIs", () => {
    expect(isSafeHttpUrl("https://github.com/BolasLien/clipboard-share")).toBe(true);
    expect(isSafeHttpUrl("http://localhost:8787/app")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeHttpUrl("not a url")).toBe(false);
  });

  it("validates image magic bytes and rejects SVG/HTML disguised as images", () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    expect(detectImageMimeFromBytes(pngBytes)).toBe("image/png");
    expect(validateImageBuffer(pngBytes, "image/png")).toEqual({ ok: true, mime: "image/png" });

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(detectImageMimeFromBytes(svgBytes)).toBeNull();
    expect(validateImageBuffer(svgBytes, "image/svg+xml").ok).toBe(false);
    expect(validateImageBuffer(svgBytes, "image/png").ok).toBe(false);
  });

  it("encodes and decodes binary image chunks losslessly", () => {
    const id = generateTransferId();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
    const buf = encodeImageChunk(id, 42, payload);
    const decoded = decodeImageChunk(buf);
    expect(decoded).not.toBeNull();
    expect(decoded?.transferId).toBe(id);
    expect(decoded?.chunkIndex).toBe(42);
    expect(Array.from(decoded?.payload || [])).toEqual([1, 2, 3, 4, 5, 250, 255]);
  });

  it("sanitizes filenames and formats byte sizes", () => {
    expect(sanitizeFileName("../../evil<script>.png")).toBe(".._.._evil_script_.png");
    expect(formatBytes(500)).toBe("1 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
  });
});
