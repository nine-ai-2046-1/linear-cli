/**
 * Shared test helpers: KV seeding, send_email stubbing, Linear viewer mocking, request helper.
 *
 * The worker exposes a module-level env-override seam (src/bindings.ts) so per-test
 * collaborators (SEND_EMAIL, a fault-injected NOTIFY_KV) replace the real bindings
 * without touching production wiring.
 */
import { expect } from "vitest";
import { env, SELF, fetchMock } from "cloudflare:test";
import { setEnvOverride } from "../src/bindings.js";
import type { Env, SendEmailMessage, SendEmailResult } from "../src/env.js";

export const SENDER_UID = "11111111-1111-1111-1111-111111111111";
export const RECIPIENT_UID = "22222222-2222-2222-2222-222222222222";
export const OTHER_ORG_UID = "33333333-3333-3333-3333-333333333333";
export const UNREGISTERED_UID = "44444444-4444-4444-4444-444444444444";

export const ORG_ALLOWED = "org-allowed-1";
export const ORG_OTHER = "org-other-9";
export const SENDER_EMAIL = "agent-a@gee2046.com";
export const RECIPIENT_EMAIL = "agent-b@gee2046.com";

export interface SentMessage extends SendEmailMessage {}

export function workerEnv(): Env {
  return env as unknown as Env;
}

/** Register a per-test env override (merges onto the runtime env). */
export function overrideEnv(override: Partial<Env>): void {
  setEnvOverride(override);
}

/** Install a recording SEND_EMAIL stub; returns the array capturing sent messages. */
export function installSendStub(handler?: (msg: SendEmailMessage) => Promise<SendEmailResult>): SentMessage[] {
  const sent: SentMessage[] = [];
  setEnvOverride({
    SEND_EMAIL: {
      async send(message: SendEmailMessage) {
        sent.push(message);
        return handler
          ? handler(message)
          : { messageId: `msg-${sent.length}` };
      },
    },
  });
  return sent;
}

/** Wipe every KV key so tests are independent. */
export async function clearKv(): Promise<void> {
  const list = await workerEnv().NOTIFY_KV.list();
  for (const k of list.keys) {
    await workerEnv().NOTIFY_KV.delete(k.name);
  }
}

export async function seedUser(uid: string, email: string, orgId: string, displayName = "agent"): Promise<void> {
  await workerEnv().NOTIFY_KV.put(
    `userid:${uid}`,
    JSON.stringify({ email, displayName, orgId, updatedAt: new Date().toISOString() }),
  );
}

/** Mint a token through /notify/auth for the given viewer; seeds its own userid record. */
export async function mintToken(uid = SENDER_UID, orgId = ORG_ALLOWED, email = SENDER_EMAIL): Promise<string> {
  await seedUser(uid, email, orgId, "Agent");
  mockViewer({ id: uid, orgId, name: "Agent", email });
  const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
    authorization: "lin_api_test_secret",
  });
  expect(res.status).toBe(200);
  return (await readJson(res)).data.token as string;
}

/** Seed the standard recipient record (same org, verified destination). */
export async function seedRecipient(
  uid = RECIPIENT_UID,
  email = RECIPIENT_EMAIL,
  orgId = ORG_ALLOWED,
): Promise<void> {
  await seedUser(uid, email, orgId, "Recipient");
}

/**
 * Mock the hardcoded Linear viewer query on api.linear.app/graphql.
 * Pass status 401/403 to simulate an invalid key; redirect:true for a 3xx.
 */
export function mockViewer(opts: {
  id: string;
  orgId: string;
  name?: string;
  email?: string;
  status?: number;
  redirect?: boolean;
}): void {
  const origin = "https://api.linear.app";
  // Reset interceptors registered by earlier tests in the same file so later
  // persisted mocks don't shadow earlier ones.
  (fetchMock.get(origin) as unknown as { cleanMocks?: () => void }).cleanMocks?.();
  if (opts.redirect) {
    fetchMock
      .get(origin)
      .intercept({ path: "/graphql", method: "POST" })
      .reply(302, "", { headers: { location: "https://evil.example.com/graphql" } })
      .persist();
    return;
  }
  fetchMock
    .get(origin)
    .intercept({ path: "/graphql", method: "POST" })
    .reply(opts.status ?? 200, {
      data: {
        viewer: {
          id: opts.id,
          name: opts.name ?? "Agent",
          email: opts.email ?? "agent@gee2046.com",
          organization: { id: opts.orgId, urlKey: "acme" },
        },
      },
    }, { headers: { "content-type": "application/json" } })
    .persist();
}

export async function postJson(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return SELF.fetch(`https://notify.local${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body ?? {}),
  });
}

export async function readJson(res: Response): Promise<any> {
  return res.json();
}

/** Async setup to await from `beforeEach`: isolate KV, install send stub, hard-network-off. */
export async function setupNotify(): Promise<void> {
  fetchMock.activate();
  fetchMock.disableNetConnect();
  installSendStub();
  await clearKv();
}

export function teardownNotify(): void {
  setEnvOverride(undefined);
  fetchMock.deactivate();
}
