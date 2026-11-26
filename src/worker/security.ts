export const MAX_SIGNAL_MESSAGE_BYTES = 16 * 1024;
export const MAX_SDP_BYTES = 12 * 1024;
export const MAX_ICE_BYTES = 2 * 1024;
export const ROOM_ID_REGEX = /^[a-f0-9]{32,64}$/;
export const PEER_ID_REGEX = /^[a-f0-9]{8,24}$/;
export const AUTH_TAG_REGEX = /^[a-f0-9]{64}$/;

export type DeviceType = "desktop" | "phone";

export type ClientSignalMessage =
  | { type: "hello"; deviceType: DeviceType; deviceLabel: string }
  | { type: "offer"; to: string; sdp: string; authTag?: string }
  | { type: "answer"; to: string; sdp: string; authTag?: string }
  | {
      type: "ice";
      to: string;
      candidate: {
        candidate: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
        usernameFragment?: string | null;
      };
    }
  | { type: "ping" }
  | { type: "rotate" };

export type ValidationResult =
  | { ok: true; value: ClientSignalMessage }
  | { ok: false; code: string; reason: string };

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function applySecurityHeaders(
  response: Response,
  request: Request,
  options?: { noStore?: boolean }
): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", CSP_DIRECTIVES);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  );
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");

  const url = new URL(request.url);
  if (url.protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }

  if (options?.noStore) {
    headers.set("Cache-Control", "no-store");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_REGEX.test(roomId);
}

export function isValidWebSocketOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const reqUrl = new URL(request.url);
    return originUrl.origin === reqUrl.origin;
  } catch {
    return false;
  }
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(obj);
  return keys.every((k) => allowed.includes(k));
}

function sanitizeLabel(input: string): string {
  // 移除控制字元並限制長度
  return input.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 24);
}

export function validateClientSignalMessage(raw: string): ValidationResult {
  const byteLength = new TextEncoder().encode(raw).byteLength;
  if (byteLength > MAX_SIGNAL_MESSAGE_BYTES) {
    return { ok: false, code: "payload_too_large", reason: "Message exceeds 16KB limit" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "invalid_json", reason: "Malformed JSON" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, code: "invalid_shape", reason: "Message must be a JSON object" };
  }

  const obj = parsed as Record<string, unknown>;
  const type = obj.type;

  switch (type) {
    case "ping": {
      if (!hasOnlyKeys(obj, ["type"])) {
        return { ok: false, code: "unexpected_fields", reason: "Unexpected fields in ping" };
      }
      return { ok: true, value: { type: "ping" } };
    }

    case "rotate": {
      if (!hasOnlyKeys(obj, ["type"])) {
        return { ok: false, code: "unexpected_fields", reason: "Unexpected fields in rotate" };
      }
      return { ok: true, value: { type: "rotate" } };
    }

    case "hello": {
      if (!hasOnlyKeys(obj, ["type", "deviceType", "deviceLabel"])) {
        return { ok: false, code: "unexpected_fields", reason: "Unexpected fields in hello" };
      }
      const deviceType = obj.deviceType;
      if (deviceType !== "desktop" && deviceType !== "phone") {
        return { ok: false, code: "invalid_device_type", reason: "Invalid deviceType" };
      }
      const rawLabel = typeof obj.deviceLabel === "string" ? obj.deviceLabel : "";
      const deviceLabel = sanitizeLabel(rawLabel) || (deviceType === "phone" ? "手機" : "電腦");
      return { ok: true, value: { type: "hello", deviceType, deviceLabel } };
    }

    case "offer":
    case "answer": {
      if (!hasOnlyKeys(obj, ["type", "to", "sdp", "authTag"])) {
        return { ok: false, code: "unexpected_fields", reason: `Unexpected fields in ${type}` };
      }
      if (typeof obj.to !== "string" || !PEER_ID_REGEX.test(obj.to)) {
        return { ok: false, code: "invalid_target", reason: "Invalid target peerId" };
      }
      if (
        typeof obj.sdp !== "string" ||
        obj.sdp.length === 0 ||
        new TextEncoder().encode(obj.sdp).byteLength > MAX_SDP_BYTES
      ) {
        return { ok: false, code: "invalid_sdp", reason: "Invalid SDP payload" };
      }
      if (obj.authTag !== undefined) {
        if (typeof obj.authTag !== "string" || !AUTH_TAG_REGEX.test(obj.authTag)) {
          return { ok: false, code: "invalid_auth_tag", reason: "Invalid authTag format" };
        }
      }
      return {
        ok: true,
        value: {
          type,
          to: obj.to,
          sdp: obj.sdp,
          ...(obj.authTag ? { authTag: obj.authTag } : {}),
        },
      };
    }

    case "ice": {
      if (!hasOnlyKeys(obj, ["type", "to", "candidate"])) {
        return { ok: false, code: "unexpected_fields", reason: "Unexpected fields in ice" };
      }
      if (typeof obj.to !== "string" || !PEER_ID_REGEX.test(obj.to)) {
        return { ok: false, code: "invalid_target", reason: "Invalid target peerId" };
      }
      const cand = obj.candidate;
      if (!cand || typeof cand !== "object" || Array.isArray(cand)) {
        return { ok: false, code: "invalid_ice", reason: "Invalid ICE candidate object" };
      }
      const c = cand as Record<string, unknown>;
      if (!hasOnlyKeys(c, ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"])) {
        return { ok: false, code: "unexpected_fields", reason: "Unexpected fields in candidate" };
      }
      if (
        typeof c.candidate !== "string" ||
        new TextEncoder().encode(c.candidate).byteLength > MAX_ICE_BYTES
      ) {
        return { ok: false, code: "invalid_ice", reason: "Invalid ICE candidate string" };
      }
      if (c.sdpMid !== undefined && c.sdpMid !== null && typeof c.sdpMid !== "string") {
        return { ok: false, code: "invalid_ice", reason: "Invalid sdpMid" };
      }
      if (
        c.sdpMLineIndex !== undefined &&
        c.sdpMLineIndex !== null &&
        (typeof c.sdpMLineIndex !== "number" || !Number.isInteger(c.sdpMLineIndex))
      ) {
        return { ok: false, code: "invalid_ice", reason: "Invalid sdpMLineIndex" };
      }
      if (
        c.usernameFragment !== undefined &&
        c.usernameFragment !== null &&
        typeof c.usernameFragment !== "string"
      ) {
        return { ok: false, code: "invalid_ice", reason: "Invalid usernameFragment" };
      }
      return {
        ok: true,
        value: {
          type: "ice",
          to: obj.to,
          candidate: {
            candidate: c.candidate,
            sdpMid: (c.sdpMid as string | null | undefined) ?? null,
            sdpMLineIndex: (c.sdpMLineIndex as number | null | undefined) ?? null,
            usernameFragment: (c.usernameFragment as string | null | undefined) ?? null,
          },
        },
      };
    }

    default:
      return { ok: false, code: "unsupported_type", reason: "Unsupported signaling message type" };
  }
}
