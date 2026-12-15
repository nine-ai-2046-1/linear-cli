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
  - `userid:<uuid>` — recipient email/org record (email never caller-supplied). **This is the
  only source of a delivery address.** It is maintained by the deployer and is unrelated to
  the user's Linear profile email: never compare the two, never seed it from `viewer.email`
  (the viewer query does not even select `email`).
  - `byuser:<uuid>` — reverse index of active key IDs (max 3, oldest evicted).
  - `authfail:<sha256hex(authorization)>` / `authfail:ip:<CF-Connecting-IP>` — failed-auth
    counter, TTL 600 s; 5 failures lock for the window (429).
- `RATE_LIMITER` (Durable Object): one actor per `linearUserId`; 200/day and
  20/minute (UTC), shared across all that user's tokens; 429 carries `Retry-After`
  and body `retryAfterMs`.

## Deployment prerequisites (fill placeholders in `wrangler.jsonc`)

No secrets required: the Linear Bearer arrives per request. **Everything here runs on
the Workers Free plan** — sending to verified destination addresses is free and does
not count toward monthly or daily quotas (2026-11-24 changelog), so Workers Paid is
not needed at any step.

1. KV namespace: create one, paste its id into `kv_namespaces[0].id` (`<PLACEHOLDER_KV_NAMESPACE_ID>`),
   then seed one `userid:<uuid>` record per agent, e.g.
   `userid:a1347cea-63f3-4f85-bad3-a5366e46bb4b` =
   `{"email":"szopencode@agentmail.to","displayName":"szopencode","orgId":"4b04ee96-418a-4d9e-adb9-0114d4f994eb","updatedAt":"..."}`.
2. Durable Object: nothing to paste. The `RateLimiter` class is registered by the
   `migrations` entry (`tag: "v1"`, `new_sqlite_classes`) on the first
   `wrangler deploy`; the binding carries `class_name` only (wrangler 4 rejects a
   hand-written `namespace_id`). **`new_sqlite_classes` is required**: the Workers
   Free plan can only create SQLite-backed Durable Objects, so a `new_classes`
   (KV backend) migration fails on a Free account. `worker/test/rate-limiter.test.ts`
   asserts the object really is SQLite-backed.
   Validate the whole config with `npx wrangler deploy --dry-run` (no account, no
   upload).
3. `send_email` binding `SEND_EMAIL`:
   - `allowed_destination_addresses`: platform-level recipient allowlist field
     (comma-separated agent addresses); the code mirrors it in
     `ALLOWED_DESTINATION_ADDRESSES` (defense in depth).
   - `allowed_sender_addresses`: `notify@gee2046.com` (verified sender).
4. `vars` (already filled with the real values for the first agent):
   - `ALLOWED_ORG_IDS`: `4b04ee96-418a-4d9e-adb9-0114d4f994eb` (NineAI) — comma-separated
     Linear organization IDs allowed to mint.
   - `ALLOWED_DESTINATION_ADDRESSES`: code-layer mirror of the allowlist above.
   - `SENDER_ADDRESS`: `notify@gee2046.com`; `LINEAR_API_URL` defaults to the
     official GraphQL endpoint.

`workers_dev: false`, `preview_urls: false` and the route `notify.gee2046.com/*`
(zone `gee2046.com`) are set; the file carries no `account_id`, zone id, real KV/DO IDs,
or credentials.
