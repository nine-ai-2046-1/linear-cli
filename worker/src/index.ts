/**
 * linear-notify email Worker — entry router.
 *
 * Posture (design.md §3.2 "端點通用收緊", guard 8):
 *  - POST only; every other method → 405.
 *  - Only `content-type: application/json`; anything else → 415.
 *  - Zero CORS headers: no Access-Control-* is ever emitted, OPTIONS gets 405.
 *  - No routing for anything other than the three notify paths.
 */

import type { Env } from "./env.js";
import { resolveEnv } from "./bindings.js";
import { handleAuth } from "./auth.js";
import { handleLogout, handleNotify } from "./notify.js";
import { errorBody } from "./http.js";
import { RateLimiter } from "./rate-limiter.js";

export default {
  async fetch(request: Request, rawEnv: Env): Promise<Response> {
    const env = resolveEnv(rawEnv);

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
    }

    const contentType = (request.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/json") {
      return errorBody("unsupported_media_type", "content-type must be application/json", 415);
    }

    const url = new URL(request.url);
    switch (url.pathname) {
      case "/notify/auth":
        return handleAuth(request, env);
      case "/notify":
        return handleNotify(request, env);
      case "/notify/logout":
        return handleLogout(request, env);
      default:
        return errorBody("not_found", "unknown path", 404);
    }
  },
};

export { RateLimiter };
export type { Env } from "./env.js";
