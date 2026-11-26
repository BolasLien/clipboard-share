import {
  applySecurityHeaders,
  isValidRoomId,
  isValidWebSocketOrigin,
} from "./security";
import { SignalingRoom, type SignalingEnv } from "./signaling-room";

export { SignalingRoom };

const WS_ROOM_PREFIX = "/ws/room/";

export default {
  async fetch(request: Request, env: SignalingEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // 1. Health endpoint（不揭露任何內部資訊）
    if (pathname === "/api/health") {
      if (request.method !== "GET") {
        return applySecurityHeaders(
          Response.json({ error: "method_not_allowed" }, { status: 405 }),
          request,
          { noStore: true }
        );
      }
      return applySecurityHeaders(
        Response.json({ ok: true, service: "scanchat-signaling" }),
        request,
        { noStore: true }
      );
    }

    // 2. WebSocket Signaling endpoint: /ws/room/<roomHash>
    if (pathname.startsWith(WS_ROOM_PREFIX)) {
      if (request.method !== "GET") {
        return applySecurityHeaders(
          Response.json({ error: "method_not_allowed" }, { status: 405 }),
          request,
          { noStore: true }
        );
      }

      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return applySecurityHeaders(
          Response.json(
            { error: "upgrade_required", message: "WebSocket upgrade required" },
            { status: 426 }
          ),
          request,
          { noStore: true }
        );
      }

      if (!isValidWebSocketOrigin(request)) {
        return applySecurityHeaders(
          Response.json(
            { error: "forbidden_origin", message: "Cross-origin WebSocket rejected" },
            { status: 403 }
          ),
          request,
          { noStore: true }
        );
      }

      const roomId = pathname.slice(WS_ROOM_PREFIX.length);
      if (!isValidRoomId(roomId)) {
        return applySecurityHeaders(
          Response.json(
            { error: "invalid_room_id", message: "Invalid room identifier" },
            { status: 400 }
          ),
          request,
          { noStore: true }
        );
      }

      // 邊緣層全域 per-IP 限流：擋住單一 IP 以大量隨機 roomId 分散到不同 DO 建空房（NX-268 / LOW-01）
      const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.WS_UPGRADE_LIMITER.limit({ key: `ws-upgrade:${clientIp}` });
      if (!success) {
        return applySecurityHeaders(
          Response.json(
            { error: "rate_limited", message: "Too many connection attempts" },
            { status: 429, headers: { "Retry-After": "60" } }
          ),
          request,
          { noStore: true }
        );
      }

      const stub = env.ROOM_DO.getByName(roomId);
      const doResponse = await stub.fetch(request);

      // WebSocket 101 Switching Protocols 不可重新包裹 Response（否則會遺失 webSocket）
      if (doResponse.status === 101) {
        return doResponse;
      }
      return applySecurityHeaders(doResponse, request, { noStore: true });
    }

    // 3. 拒絕未知 API 路徑
    if (pathname.startsWith("/api/") || pathname.startsWith("/ws/")) {
      return applySecurityHeaders(
        Response.json({ error: "not_found" }, { status: 404 }),
        request,
        { noStore: true }
      );
    }

    // 4. 靜態資產與 Clean URL 路由（/ 與 /app）
    if (request.method !== "GET" && request.method !== "HEAD") {
      return applySecurityHeaders(
        new Response("Method Not Allowed", { status: 405 }),
        request,
        { noStore: true }
      );
    }

    let assetRequest = request;
    let isAppRoute = false;

    if (pathname === "/app" || pathname === "/app/" || pathname === "/app.html") {
      isAppRoute = true;
      const appUrl = new URL("/app.html", url.origin);
      assetRequest = new Request(appUrl.toString(), {
        method: request.method,
        headers: request.headers,
      });
    }

    const assetResponse = await env.ASSETS.fetch(assetRequest);
    if (assetResponse.status === 404) {
      return applySecurityHeaders(
        new Response("Not Found", { status: 404 }),
        request,
        { noStore: true }
      );
    }

    return applySecurityHeaders(assetResponse, request, {
      noStore: isAppRoute || pathname === "/" || pathname === "/index.html",
    });
  },
} satisfies ExportedHandler<SignalingEnv>;
