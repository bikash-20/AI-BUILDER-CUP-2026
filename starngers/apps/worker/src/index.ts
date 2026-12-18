import {
  buildCorsHeaders,
  isSecureWebSocketRequest,
  verifyAdminToken,
} from "./admin-auth";

export { ChatRoom } from "./chat-room";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (url.pathname === "/health") {
        return Response.json({ ok: true });
      }

      if (url.pathname === "/ws") {
        if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
          return new Response("Expected WebSocket upgrade", { status: 426 });
        }
        if (!isSecureWebSocketRequest(request)) {
          return new Response("WSS required", { status: 426 });
        }
        const stub = env.CHAT_ROOM.getByName("global");
        return stub.fetch(request);
      }

      if (url.pathname === "/admin/stats") {
        const corsHeaders = buildCorsHeaders(request, env.ALLOWED_ORIGINS);

        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: corsHeaders });
        }

        if (request.method !== "GET") {
          return Response.json(
            { error: "Method not allowed" },
            { status: 405, headers: corsHeaders }
          );
        }

        const authorized = await verifyAdminToken(request, env.ADMIN_TOKEN);
        if (!authorized) {
          return Response.json(
            { error: "Unauthorized" },
            { status: 401, headers: corsHeaders }
          );
        }

        const stub = env.CHAT_ROOM.getByName("global");
        const stats = await stub.getAdminStats();
        corsHeaders.set("Cache-Control", "no-store");
        return Response.json(stats, { status: 200, headers: corsHeaders });
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "unhandled worker error",
          path: url.pathname,
          method: request.method,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
