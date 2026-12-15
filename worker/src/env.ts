/**
 * Binding and environment types for the linear-notify email Worker.
 *
 * Deployed bindings (see wrangler.jsonc):
 *  - NOTIFY_KV            KV namespace holding `key:` / `userid:` / `byuser:` / `authfail:` records.
 *  - RATE_LIMITER         Durable Object namespace; one actor per linearUserId.
 *  - SEND_EMAIL           Cloudflare Email Sending binding (platform-level destination allowlist).
 */

export interface SendEmailMessage {
  to: string;
  from: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}

export interface SendEmailResult {
  messageId: string;
}

export interface SendEmailBinding {
  send(message: SendEmailMessage): Promise<SendEmailResult>;
}

/** Vars resolved from wrangler.jsonc `vars` (placeholders at authoring time). */
export interface Env {
  NOTIFY_KV: KVNamespace;
  RATE_LIMITER: DurableObjectNamespace;
  SEND_EMAIL: SendEmailBinding;
  /** Comma-separated Linear organization IDs allowed to mint tokens. */
  ALLOWED_ORG_IDS?: string;
  /** Code-layer mirror of the binding's allowed_destination_addresses (defense in depth). */
  ALLOWED_DESTINATION_ADDRESSES?: string;
  /** Verified sender address; defaults to notify@gee2046.com. */
  SENDER_ADDRESS?: string;
  /** Linear GraphQL endpoint; defaults to the official API. */
  LINEAR_API_URL?: string;
  /** Optional overrides for the rate limits (defaults 200/day, 20/min). */
  RATE_DAILY?: string;
  RATE_PER_MINUTE?: string;
}

/** `key:<sha256hex(token)>` record. Only the hash of the token is stored. */
export interface KeyRecord {
  linearUserId: string;
  linearUserName: string;
  orgId: string;
  createdAt: string;
  expiresAt: string;
  revoked: boolean;
}

/** `userid:<uuid>` record. The email address is never caller-supplied. */
export interface UserRecord {
  email: string;
  displayName: string;
  orgId: string;
  updatedAt: string;
}

/** `byuser:<uuid>` reverse index of active token key IDs (max 3, oldest evicted). */
export interface ByUserRecord {
  activeKeyIds: string[];
}

/**
 * Shape returned by the hardcoded Linear `viewer` query.
 *
 * `email` is deliberately absent: the Linear profile email has no relation to the
 * delivery address (which lives only in `userid:<uuid>.email`), and asking for it would
 * invite the forbidden "do they match?" check (design.md §3.3, user instruction 2026-12-13).
 */
export interface LinearViewer {
  id: string;
  name: string;
  organization: { id: string; urlKey?: string };
}
