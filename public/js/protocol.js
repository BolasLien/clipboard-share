// WebRTC DataChannel 應用層傳輸協定（文字、安全連結、分片圖片）
export const PROTOCOL_VERSION = 1;
export const MAX_TEXT_BYTES = 256 * 1024; // 256 KB
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const IMAGE_CHUNK_BYTES = 16 * 1024; // 16 KB
export const TRANSFER_ID_LEN = 16; // 16 hex chars
export const BINARY_HEADER_BYTES = TRANSFER_ID_LEN + 4; // 16 bytes ASCII id + 4 bytes uint32BE chunkIndex

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export function generateTransferId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isSafeHttpUrl(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeFileName(name, fallback = "image.png") {
  const cleaned = String(name || "")
    .replace(/[\u0000-\u001F\u007F\\/:*?"<>|]/g, "_")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

/**
 * 透過檔案魔數（Magic Bytes）判斷真實圖片 MIME，避免偽造副檔名或 SVG 注入。
 */
export function detectImageMimeFromBytes(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // AVIF: ....ftypavif or ....ftypavis
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return "image/avif";
  }
  return null;
}

export function validateImageBuffer(bytes, declaredMime) {
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, reason: "圖片內容是空的" };
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, reason: "圖片太大（上限 10 MB）" };
  }
  const detected = detectImageMimeFromBytes(bytes);
  if (!detected || !ALLOWED_IMAGE_MIMES.has(detected)) {
    return { ok: false, reason: "只支援 PNG、JPG、WebP、GIF、AVIF 圖片" };
  }
  if (declaredMime && !ALLOWED_IMAGE_MIMES.has(declaredMime)) {
    return { ok: false, reason: "不支援這個圖片格式" };
  }
  return { ok: true, mime: detected };
}

export function encodeImageChunk(transferId, chunkIndex, chunkBytes) {
  if (transferId.length !== TRANSFER_ID_LEN) {
    throw new Error("Invalid transferId length");
  }
  const out = new Uint8Array(BINARY_HEADER_BYTES + chunkBytes.byteLength);
  for (let i = 0; i < TRANSFER_ID_LEN; i++) {
    out[i] = transferId.charCodeAt(i);
  }
  const view = new DataView(out.buffer);
  view.setUint32(TRANSFER_ID_LEN, chunkIndex, false);
  out.set(chunkBytes, BINARY_HEADER_BYTES);
  return out.buffer;
}

export function decodeImageChunk(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength <= BINARY_HEADER_BYTES) return null;
  let transferId = "";
  for (let i = 0; i < TRANSFER_ID_LEN; i++) {
    transferId += String.fromCharCode(bytes[i]);
  }
  if (!/^[a-f0-9]{16}$/.test(transferId)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkIndex = view.getUint32(TRANSFER_ID_LEN, false);
  const payload = bytes.slice(BINARY_HEADER_BYTES);
  return { transferId, chunkIndex, payload };
}

export function formatBytes(size) {
  if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + " MB";
  return Math.max(1, Math.round(size / 1024)) + " KB";
}
