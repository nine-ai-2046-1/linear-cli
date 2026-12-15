/**
 * POST /notify  and  POST /notify/logout
 *
 * /notify validates the token, re-validates target/recipient server-side, enforces the
 * per-person rate limiter, and hands a bare ID to the email binding. Subject and body
 * contain nothing but the target ID (design.md §3.4); the sender identity rides only in
 * the two X-Linear-Notify-* headers.
 *
 * Every KV exception fails closed (503 `internal`); there is no fallback that allows a send.
 */

import type { Env, KeyRecord, UserRecord } from "./env.js";
import { errorBody, isValidEmailShape, jsonBody, normalizeRecipient, normalizeTarget, sha256hex, splitList } from "./http.js";

interface ConsumeDecision {
  allowed: boolean;
  reason?: "minute" | "day";
  retryAfterMs?: number;
}

const DEFAULT_SENDER = "notify@gee2046.com";

/** Map a send_email binding error onto the stable Worker codes (design.md §3.2 step 8). */
function mapSendError(err: unknown): { status: number; code: string; retryAfterMs?: number } {
  const code =
    err instanceof Error && "code" in err ? (err as unknown as { code?: string }).code : undefined;
  switch (code) {
    case "E_RATE_LIMIT_EXCEEDED": {
      const retryAfterMs =
        err instanceof Error && "retryAfterMs" in err && typeof (err as { retryAfterMs?: number }).retryAfterMs === "number"
          ? (err as { retryAfterMs: number }).retryAfterMs
          : 30_000;
      return { status: 429, code: "rate_limited", retryAfterMs };
    }
    case "E_RECIPIENT_SUPPRESSED":
      return { status: 502, code: "recipient_suppressed" };
    case "E_RECIPIENT_NOT_ALLOWED":
    case "E_RECIPIENT_PLAN_RESTRICTED":
      return { status: 502, code: "recipient_not_verified" };
    case "E_SENDER_NOT_VERIFIED":
      return { status: 502, code: "email_failed" };
    default:
      return { status: 502, code: "email_failed" };
  }
}

function bearerToken(req: Request): string | undefined {
  const authorization = req.headers.get("authorization");
  if (!authorization) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  return match?.[1];
}

async function loadKeyRecord(env: Env, token: string): Promise<
  | { ok: true; record: KeyRecord; keyId: string }
  | { ok: false; response: Response }
> {
  const keyId = await sha256hex(token);
  let raw: string | null;
  try {
    raw = await env.NOTIFY_KV.get(`key:${keyId}`);
  } catch {
    return { ok: false, response: errorBody("internal", "temporarily unavailable", 503) };
  }
  if (!raw) {
    return { ok: false, response: errorBody("invalid_token", "authentication failed", 401) };
  }
  let record: KeyRecord;
  try {
    record = JSON.parse(raw) as KeyRecord;
  } catch {
    return { ok: false, response: errorBody("internal", "temporarily unavailable", 503) };
  }
  if (!record || typeof record.linearUserId !== "string" || typeof record.orgId !== "string") {
    return { ok: false, response: errorBody("internal", "temporarily unavailable", 503) };
  }
  if (record.revoked) {
    return { ok: false, response: errorBody("token_revoked", "authentication failed", 401) };
  }
  if (record.expiresAt && new Date(record.expiresAt).getTime() < Date.now()) {
    return { ok: false, response: errorBody("invalid_token", "authentication failed", 401) };
  }
  return { ok: true, record, keyId };
}

export async function handleNotify(req: Request, env: Env): Promise<Response> {
  const token = bearerToken(req);
  if (!token) {
    return errorBody("missing_token", "authentication failed", 401);
  }

  const loaded = await loadKeyRecord(env, token);
  if (!loaded.ok) return loaded.response;
  const { record, keyId } = loaded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorBody("bad_request", "malformed JSON body", 400);
  }
  const parsed = (body ?? {}) as Record<string, unknown>;

  if (parsed.channel !== "email") {
    return errorBody("unsupported_channel", "only the email channel is supported", 400);
  }

  const target = normalizeTarget(parsed.target);
  if (target === undefined) {
    return errorBody("bad_target", "target is not a valid issue identifier or project UUID", 400);
  }

  const recipient = normalizeRecipient(parsed.recipient);
  if (recipient === undefined) {
    return errorBody("bad_recipient", "recipient must be a Linear user UUID", 400);
  }

  // Resolve the recipient email strictly from KV; never from caller input.
  let userRaw: string | null;
  try {
    userRaw = await env.NOTIFY_KV.get(`userid:${recipient}`);
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }
  if (!userRaw) {
    return errorBody("user_not_mapped", "recipient is not registered for notify mail", 404);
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
  // Same-org boundary only; never compare record.linearUserId === recipient (U13).
  if (userRecord.orgId !== record.orgId) {
    return errorBody("not_registered", "recipient belongs to another workspace", 403);
  }

  // Code-layer mirror of the binding's allowed_destination_addresses (guard 6).
  const allowedDestinations = splitList(env.ALLOWED_DESTINATION_ADDRESSES).map((a) => a.toLowerCase());
  if (!allowedDestinations.includes(userRecord.email.toLowerCase())) {
    return errorBody("recipient_not_verified", "recipient address is not a verified destination", 502);
  }
  if (!isValidEmailShape(userRecord.email)) {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // Per-person atomic rate limit (shared by every active token of this person).
  const limiterId = env.RATE_LIMITER.idFromName(record.linearUserId);
  const stub = env.RATE_LIMITER.get(limiterId);
  let decision: ConsumeDecision;
  try {
    const res = await stub.fetch("https://limiter.local/consume", {
      method: "POST",
      body: JSON.stringify({ now: Date.now() }),
    });
    decision = (await res.json()) as ConsumeDecision;
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }
  if (!decision.allowed) {
    const retryAfterMs = decision.retryAfterMs ?? 30_000;
    return errorBody(
      "rate_limited",
      "rate limit exceeded",
      429,
      { retryAfterMs },
      { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) },
    );
  }

  const sender = env.SENDER_ADDRESS?.trim() || DEFAULT_SENDER;
  try {
    const result = await env.SEND_EMAIL.send({
      to: userRecord.email,
      from: sender,
      subject: target,
      text: target,
      headers: {
        "X-Linear-Notify-Sender": record.linearUserId,
        "X-Linear-Notify-Key": keyId.slice(0, 8),
      },
    });
    return jsonBody({
      messageId: result.messageId,
      to: userRecord.email,
      target,
      recipient,
      channel: "email",
    });
  } catch (err) {
    const mapped = mapSendError(err);
    const headers =
      mapped.retryAfterMs !== undefined
        ? { "Retry-After": String(Math.max(1, Math.ceil(mapped.retryAfterMs / 1000))) }
        : undefined;
    const extra = mapped.retryAfterMs !== undefined ? { retryAfterMs: mapped.retryAfterMs } : undefined;
    return errorBody(mapped.code, "delivery failed", mapped.status, extra, headers);
  }
}

export async function handleLogout(req: Request, env: Env): Promise<Response> {
  const token = bearerToken(req);
  if (!token) {
    return errorBody("missing_token", "authentication failed", 401);
  }

  const loaded = await loadKeyRecord(env, token);
  if (!loaded.ok) return loaded.response;
  const { record, keyId } = loaded;

  // Mark revoked (idempotent: an already-revoked token still returns 200).
  try {
    const patched: KeyRecord = { ...record, revoked: true };
    await env.NOTIFY_KV.put(`key:${keyId}`, JSON.stringify(patched), {
      expirationTtl: 90 * 24 * 60 * 60,
    });
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  // Remove from the byuser reverse index.
  try {
    const byRaw = await env.NOTIFY_KV.get(`byuser:${record.linearUserId}`);
    if (byRaw) {
      let active: string[] = [];
      try {
        active = ((JSON.parse(byRaw) as { activeKeyIds?: unknown }).activeKeyIds ?? []) as string[];
      } catch {
        active = [];
      }
      active = active.filter((id) => id !== keyId);
      await env.NOTIFY_KV.put(`byuser:${record.linearUserId}`, JSON.stringify({ activeKeyIds: active }));
    }
  } catch {
    return errorBody("internal", "temporarily unavailable", 503);
  }

  return jsonBody({ revoked: true });
}
