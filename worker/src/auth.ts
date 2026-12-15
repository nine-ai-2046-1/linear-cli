/**
 * POST /notify/auth
 *
 * Exchanges a caller's Linear API key for a low-privilege notify token.
 *
 * Security posture (design.md §3.2, §4.1):
 *  - The `viewer` GraphQL query is hardcoded here; the caller's body/query/variables are
 *    never forwarded. This endpoint must never become an authenticated GraphQL proxy.
 *  - Upstream fetch uses `redirect: "manual"`; a 3xx aborts the request and the Bearer is
 *    never followed to another host.
 *  - 401 / 403 / 429 failures share the exact same body sentence and a fixed 250 ms delay so
 *    the endpoint cannot be used as a key-validity oracle beyond the allowlist.
 *  - 5 failures per key within 10 minutes lock the key out with 429 until the window ends.
 *  - Any KV exception fails closed with 503 `internal`; there is no fallback path.
 */

import type { Env, KeyRecord, LinearViewer, UserRecord } from "./env.js";
import {
  errorBody,
  jsonBody,
  randomBase64Url,
  sha256hex,
  sleep,
  splitList,
} from "./http.js";

/**
 * Hardcoded viewer query — never accept a caller-supplied query/variables/operationName.
 *
 * `email` is intentionally NOT selected: the Linear profile email is unrelated to where
 * notify mail is delivered, so the Worker never sees it and cannot compare it
 * (design.md §3.3, user instruction 2026-12-13).
 */
const VIEWER_QUERY = "query NotifyViewer { viewer { id name organization { id urlKey } } }";

const TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days
const AUTH_FAIL_LIMIT = 5;
const AUTH_FAIL_WINDOW_SECONDS = 600;
const FIXED_AUTH_DELAY_MS = 250;

const UNIFORM_AUTH_MESSAGE = "authentication failed";

interface ViewerOk {
  ok: true;
  viewer: LinearViewer;
}
interface ViewerFailed {
  ok: false;
  reason: "invalid" | "transport";
}

/** Call Linear with the caller's key; never echo the upstream error body. */
async function fetchViewer(authorization: string, apiUrl: string): Promise<ViewerOk | ViewerFailed> {
  let res: Response;
  try {
    res = await fetch(apiUrl, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ query: VIEWER_QUERY }),
      redirect: "manual",
    });
  } catch {
    return { ok: false, reason: "transport" };
  }
  // redirect: "manual" leaves 3xx un-followed: abort instead of leaking the Bearer onward.
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, reason: "transport" };
  }
  if (res.status !== 200) {
    return { ok: false, reason: "invalid" };
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return { ok: false, reason: "transport" };
  }
  const viewer = (payload as { data?: { viewer?: Partial<LinearViewer> } })?.data?.viewer;
  if (!viewer || !viewer.id || !viewer.organization?.id) {
    return { ok: false, reason: "invalid" };
  }
  return {
    ok: true,
    viewer: {
      id: viewer.id,
      name: viewer.name ?? "",
      organization: { id: viewer.organization.id, urlKey: viewer.organization.urlKey },
    },
  };
}

/**
 * Fail-closed auth response: fixed delay, uniform sentence, distinct stable code.
 * The code still differs (the CLI branches on it); only the human message is uniform.
 */
async function delayedAuthError(status: number, code: string): Promise<Response> {
  await sleep(FIXED_AUTH_DELAY_MS);
  return errorBody(code, UNIFORM_AUTH_MESSAGE, status);
}

/** Counter key: header hash when present, else `ip:<CF-Connecting-IP>`. */
async function failCounterKey(req: Request): Promise<string> {
  const authorization = req.headers.get("authorization");
  if (authorization) {
    // Never put the credential itself in a KV key name (KV keys are visible to anyone who can
    // read the namespace and would outlive the request): hash it exactly like a token id.
    return `authfail:key:${await sha256hex(authorization)}`;
  }
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  return `authfail:ip:${ip}`;
}

async function readFailCount(env: Env, key: string): Promise<number> {
  const raw = await env.NOTIFY_KV.get(key);
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { count?: unknown };
    return typeof parsed.count === "number" ? parsed.count : 0;
  } catch {
    return 0;
  }
}

async function recordAuthFailure(env: Env, key: string): Promise<void> {
  const count = await readFailCount(env, key);
  await env.NOTIFY_KV.put(
    key,
    JSON.stringify({ count: count + 1, firstAt: new Date().toISOString() }),
    { expirationTtl: AUTH_FAIL_WINDOW_SECONDS },
  );
}

export async function handleAuth(req: Request, env: Env): Promise<Response> {
  const authorization = req.headers.get("authorization");
  const failKey = await failCounterKey(req);

  // Lockout check before doing any upstream work.
  try {
    const count = await readFailCount(env, failKey);
    if (count >= AUTH_FAIL_LIMIT) {
      return delayedAuthError(429, "rate_limited");
    }
  } catch {
    // KV exception fails closed.
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // 1. Missing credential header.
  if (!authorization) {
    try {
      await recordAuthFailure(env, failKey);
    } catch {
      return errorBody("internal", "temporarily unavailable", 503);
    }
    return delayedAuthError(401, "missing_linear_credential");
  }

  // 2. Validate the Linear key against the hardcoded viewer query.
  const apiUrl = env.LINEAR_API_URL ?? "https://api.linear.app/graphql";
  const viewerResult = await fetchViewer(authorization, apiUrl);
  if (!viewerResult.ok) {
    if (viewerResult.reason === "transport") {
      // Upstream unreachable / redirected / malformed: fail closed, do not count as a bad key.
      return errorBody("internal", "temporarily unavailable", 503);
    }
    try {
      await recordAuthFailure(env, failKey);
    } catch {
      return errorBody("internal", "temporarily unavailable", 503);
    }
    return delayedAuthError(401, "linear_key_revoked");
  }
  const viewer = viewerResult.viewer;

  // 3. Organization allowlist.
  const allowedOrgs = splitList(env.ALLOWED_ORG_IDS).map((s) => s.toLowerCase());
  if (!allowedOrgs.includes(viewer.organization.id.toLowerCase())) {
    try {
      await recordAuthFailure(env, failKey);
    } catch {
      return errorBody("internal", "temporarily unavailable", 503);
    }
    return delayedAuthError(403, "workspace_not_allowed");
  }

  // 4. The caller's own Linear user must be registered for notify mail.
  let userRaw: string | null;
  try {
    userRaw = await env.NOTIFY_KV.get(`userid:${viewer.id}`);
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }
  if (!userRaw) {
    try {
      await recordAuthFailure(env, failKey);
    } catch {
      return errorBody("internal", "temporarily unavailable", 503);
    }
    return delayedAuthError(403, "not_registered");
  }
  let userRecord: UserRecord;
  try {
    userRecord = JSON.parse(userRaw) as UserRecord;
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }
  if (!userRecord || !userRecord.email || !userRecord.orgId) {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // 5. Mint: 32 random bytes → base64url; keyId = sha256hex(token) (hash only in KV).
  const token = randomBase64Url(32);
  const keyId = await sha256hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_SECONDS * 1000).toISOString();
  const record: KeyRecord = {
    linearUserId: viewer.id,
    linearUserName: viewer.name,
    orgId: viewer.organization.id,
    createdAt: now.toISOString(),
    expiresAt,
    revoked: false,
  };

  try {
    await env.NOTIFY_KV.put(`key:${keyId}`, JSON.stringify(record), {
      expirationTtl: TOKEN_TTL_SECONDS,
    });
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // 6. Maintain byuser reverse index (max 3 active keys, oldest evicted).
  try {
    let active: string[] = [];
    const byRaw = await env.NOTIFY_KV.get(`byuser:${viewer.id}`);
    if (byRaw) {
      try {
        active = ((JSON.parse(byRaw) as { activeKeyIds?: unknown }).activeKeyIds ?? []) as string[];
      } catch {
        active = [];
      }
    }
    active = active.filter((id) => id !== keyId);
    active.push(keyId);
    while (active.length > 3) active.shift();
    await env.NOTIFY_KV.put(`byuser:${viewer.id}`, JSON.stringify({ activeKeyIds: active }));
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // Clear the failure counter on success (best effort; a cleanup failure must not fail mint).
  try {
    await env.NOTIFY_KV.delete(failKey);
  } catch {
    // ignored
  }

  return jsonBody({
    token,
    linearUserId: viewer.id,
    linearUserName: viewer.name,
    expiresAt,
  });
}
