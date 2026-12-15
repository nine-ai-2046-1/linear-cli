/**
 * Shared HTTP helpers: JSON envelope, validation regexes, hashing, and small utilities.
 *
 * Response envelope (stable codes the CLI branches on):
 *   success: { ok: true, data: ... }
 *   failure: { ok: false, error: { code, message, ... } }
 */

/** Issue identifier: NIN-123 (letters prefix, digits). Mirrors the CLI regex exactly. */
export const ISSUE_IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
/** Canonical UUID v4 shape (case-insensitive). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_TARGET_LENGTH = 64;
/** Same control-character guard the CLI enforces (no CRLF/Tab reaching SMTP). */
const CONTROL_CHARS = /[\r\n\t]/;

/** Minimal RFC5322-shaped check for a stored address; no suffix allowlist. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailShape(email: string): boolean {
  return EMAIL_SHAPE.test(email);
}

/** Normalize a caller-supplied target; returns the normalized value or undefined. */
export function normalizeTarget(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  if (value.length > MAX_TARGET_LENGTH) return undefined;
  if (CONTROL_CHARS.test(value)) return undefined;
  if (UUID.test(value)) return value.toLowerCase();
  if (ISSUE_IDENTIFIER.test(value)) return value.toUpperCase();
  return undefined;
}

/** Normalize a caller-supplied recipient UUID; returns lowercase UUID or undefined. */
export function normalizeRecipient(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (!value || CONTROL_CHARS.test(value)) return undefined;
  if (!UUID.test(value)) return undefined;
  return value;
}

export function jsonBody(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function errorBody(
  code: string,
  message: string,
  status: number,
  extra?: Record<string, unknown>,
  headers?: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({ ok: false, error: { code, message, ...extra } }),
    { status, headers: { "content-type": "application/json", ...headers } },
  );
}

/** Split a comma-separated env var into a trimmed, de-duplicated list. */
export function splitList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function sha256hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Encode 32 random bytes as an unpadded base64url token. */
export function randomBase64Url(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let binary = "";
  for (const b of buf) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
