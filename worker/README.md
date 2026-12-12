# linear-notify email Worker

Cloudflare Worker for the Linear Notify email channel. Three POST endpoints,
isolated from the CLI package (own `package.json`/`tsconfig.json`/`vitest.config.ts`).

## Endpoints

- `POST /notify/auth` — mint a notification key from a caller-supplied Linear Bearer.
- `POST /notify` — deliver a notification email to a registered recipient.
- `POST /notify/logout` — revoke the supplied key.

Posture: POST only (other methods → 405); `content-type: application/json` only
(else → 415); zero CORS headers; upstream Linear fetch uses `redirect: "manual"`
(3xx aborts); KV exceptions fail closed with 503; auth failures (401/403/429)
share one fixed message and a fixed 250 ms delay.

## Run tests (fully offline, no CF account)

```bash
cd worker
npm install
npm test          # vitest run via @cloudflare/vitest-pool-workers (Miniflare)
npm run typecheck # tsc --noEmit
```

Tests run against an in-memory Miniflare KV + the real RateLimiter Durable Object;
`send_email` and the Linear GraphQL call are stubbed in `test/helpers.ts`.

## Storage

- `NOTIFY_KV` (KV namespace):
  - `key:<sha256hex(token)>` — key record (linearUserId, orgId, expiresAt, revoked).
  - `userid:<uuid>` — recipient email/org record (email never caller-supplied).
  - `byuser:<uuid>` — reverse index of active key IDs (max 3, oldest evicted).
  - `authfail:<sha256hex(authorization)>` / `authfail:ip:<CF-Connecting-IP>` — failed-auth
    counter, TTL 600 s; 5 failures lock for the window (429).
- `RATE_LIMITER` (Durable Object): one actor per `linearUserId`; 200/day and
  20/minute (UTC), shared across all that user's tokens; 429 carries `Retry-After`
  and body `retryAfterMs`.

## Deployment prerequisites (fill placeholders in `wrangler.jsonc`)

No secrets required: the Linear Bearer arrives per request.

1. KV namespace: create one, paste its id into `kv_namespaces[0].id` (`<PLACEHOLDER_KV_NAMESPACE_ID>`).
2. Durable Object: nothing to paste. The `RateLimiter` class is registered by the
   `migrations` entry (`tag: "v1"`) on the first `wrangler deploy`; the binding
   carries `class_name` only (wrangler 4 rejects a hand-written `namespace_id`).
   Validate the whole config with `npx wrangler deploy --dry-run` (no account, no
   upload).
3. `send_email` binding `SEND_EMAIL`:
   - `allowed_destination_addresses`: platform-level recipient allowlist field
     (comma-separated agent addresses); the code mirrors it in
     `ALLOWED_DESTINATION_ADDRESSES` (defense in depth).
   - `allowed_sender_addresses`: `notify@gee2046.com` (verified sender).
4. `vars`:
   - `ALLOWED_ORG_IDS`: comma-separated Linear organization IDs allowed to mint.
   - `ALLOWED_DESTINATION_ADDRESSES`: code-layer mirror of the allowlist above.
   - `SENDER_ADDRESS`: `notify@gee2046.com`; `LINEAR_API_URL` defaults to the
     official GraphQL endpoint.

`workers_dev: false` and `preview_urls: false` are set; the file carries no
`account_id`, zone id, real IDs, or credentials.
