// 房間碼產生（CSPRNG）、正規化、雜湊路由鍵與 SDP DTLS Fingerprint HMAC 驗證
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"; // 30 字元（去除 0/O/1/I/L）
const CODE_LEN = 12;

export function generateRoomCode() {
  const chars = [];
  // 使用 rejection sampling 避免 modulo bias（240 是 30 的倍數）
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length;
  const buf = new Uint8Array(24);
  while (chars.length < CODE_LEN) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && chars.length < CODE_LEN; i++) {
      if (buf[i] < limit) {
        chars.push(ALPHABET[buf[i] % ALPHABET.length]);
      }
    }
  }
  return formatRoomCode(chars.join(""));
}

export function normalizeRoomCode(input) {
  return String(input || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .slice(0, CODE_LEN);
}

export function formatRoomCode(input) {
  const clean = normalizeRoomCode(input);
  return clean.replace(/(.{4})(?=.)/g, "$1-");
}

export function isValidRoomCode(input) {
  const clean = normalizeRoomCode(input);
  if (clean.length !== CODE_LEN) return false;
  for (const ch of clean) {
    if (!ALPHABET.includes(ch)) return false;
  }
  return true;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 計算房間的 Signaling 路由 ID（SHA-256），使 Signaling 伺服器不必接觸原始房間碼。
 */
export async function deriveRoomId(roomCode) {
  const normalized = normalizeRoomCode(roomCode);
  const data = new TextEncoder().encode("clipboard-share:room:v1:" + normalized);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export function extractSdpFingerprint(sdp) {
  const matches = String(sdp || "").match(/^a=fingerprint:[^\r\n]+/gm);
  if (!matches || matches.length === 0) return null;
  return matches.map((m) => m.trim().toLowerCase()).sort().join("\n");
}

async function importHmacKey(roomCode) {
  const normalized = normalizeRoomCode(roomCode);
  const raw = new TextEncoder().encode("clipboard-share:sdp-auth:v1:" + normalized);
  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

/**
 * 以房間碼作為共享金鑰對 SDP 的 DTLS fingerprint 簽章，防止 Signaling 中間人竄改。
 */
export async function signSdpFingerprint(roomCode, sdp) {
  const fp = extractSdpFingerprint(sdp);
  if (!fp) return null;
  const key = await importHmacKey(roomCode);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(fp));
  return bytesToHex(new Uint8Array(sig));
}

export async function verifySdpFingerprint(roomCode, sdp, authTag) {
  if (!authTag || !/^[a-f0-9]{64}$/.test(authTag)) return false;
  const expected = await signSdpFingerprint(roomCode, sdp);
  if (!expected || expected.length !== authTag.length) return false;
  // Constant-time comparison
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ authTag.charCodeAt(i);
  }
  return diff === 0;
}
