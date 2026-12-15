import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchMock } from "cloudflare:test";
import {
  mockViewer,
  ORG_ALLOWED,
  ORG_OTHER,
  postJson,
  readJson,
  SENDER_EMAIL,
  SENDER_UID,
  setupNotify,
  seedUser,
  teardownNotify,
  workerEnv,
} from "./helpers.js";

async function sha256hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("POST /notify/auth", () => {
  beforeEach(async () => {
    await setupNotify();
  });
  afterEach(() => teardownNotify());

  it("mints a token for a registered allowed-org viewer and writes KV records", async () => {
    await seedUser(SENDER_UID, SENDER_EMAIL, ORG_ALLOWED, "Agent A");
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, name: "Agent A", email: SENDER_EMAIL });

    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.ok).toBe(true);
    expect(body.data.token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(body.data.linearUserId).toBe(SENDER_UID);
    expect(body.data.linearUserName).toBe("Agent A");
    expect(typeof body.data.expiresAt).toBe("string");

    // The KV record stores only the token hash, never the token itself.
    const kv = workerEnv().NOTIFY_KV;
    const keys = await kv.list();
    const keyRecordKey = keys.keys.map((k) => k.name).find((n) => n.startsWith("key:"));
    expect(keyRecordKey).toBeDefined();
    const record = JSON.parse((await kv.get(keyRecordKey!))!) as {
      revoked: boolean;
      linearUserId: string;
      orgId: string;
    };
    expect(record.revoked).toBe(false);
    expect(record.linearUserId).toBe(SENDER_UID);
    expect(record.orgId).toBe(ORG_ALLOWED);

    const byUser = JSON.parse((await kv.get(`byuser:${SENDER_UID}`))!) as { activeKeyIds: string[] };
    expect(byUser.activeKeyIds).toHaveLength(1);
  });

  it("evicts the oldest active key when more than 3 are minted", async () => {
    await seedUser(SENDER_UID, SENDER_EMAIL, ORG_ALLOWED, "Agent A");
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, name: "Agent A", email: SENDER_EMAIL });

    const minted: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
        authorization: "lin_api_test_secret",
      });
      expect(res.status).toBe(200);
      minted.push((await readJson(res)).data.token as string);
    }
    const byUser = JSON.parse(
      (await workerEnv().NOTIFY_KV.get(`byuser:${SENDER_UID}`))!,
    ) as { activeKeyIds: string[] };
    expect(byUser.activeKeyIds).toHaveLength(3);
    // The first minted token's hash has been evicted from the index.
    const firstHash = await sha256hex(minted[0]!);
    expect(byUser.activeKeyIds).not.toContain(firstHash);
  });

  it("rejects a missing authorization header with missing_linear_credential", async () => {
    const res = await postJson("/notify/auth", { purpose: "linear-notify" });
    expect(res.status).toBe(401);
    const body = await readJson(res);
    expect(body.error.code).toBe("missing_linear_credential");
    expect(body.error.message).toBe("authentication failed");
  });

  it("rejects an invalid Linear key with linear_key_revoked", async () => {
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, status: 401 });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_bad_secret",
    });
    expect(res.status).toBe(401);
    const body = await readJson(res);
    expect(body.error.code).toBe("linear_key_revoked");
    expect(body.error.message).toBe("authentication failed");
  });

  it("rejects a non-allowlisted workspace with workspace_not_allowed", async () => {
    await seedUser(SENDER_UID, SENDER_EMAIL, ORG_ALLOWED, "Agent A");
    mockViewer({ id: SENDER_UID, orgId: ORG_OTHER, name: "Agent A", email: SENDER_EMAIL });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    expect(res.status).toBe(403);
    const body = await readJson(res);
    expect(body.error.code).toBe("workspace_not_allowed");
    expect(body.error.message).toBe("authentication failed");
  });

  it("rejects an unregistered viewer with not_registered", async () => {
    // No userid:<SENDER_UID> record seeded.
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, name: "Agent A", email: SENDER_EMAIL });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    expect(res.status).toBe(403);
    const body = await readJson(res);
    expect(body.error.code).toBe("not_registered");
    expect(body.error.message).toBe("authentication failed");
  });

  it("locks the key out after 5 failures and returns 429 until the window ends", async () => {
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, status: 401 });
    for (let i = 0; i < 5; i += 1) {
      const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
        authorization: "lin_api_bad_secret",
      });
      expect(res.status).toBe(401);
    }
    const locked = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_bad_secret",
    });
    expect(locked.status).toBe(429);
    const body = await readJson(locked);
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.message).toBe("authentication failed");
  });

  it("fails closed with 503 when Linear answers with a redirect (redirect: manual)", async () => {
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, redirect: true });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    expect(res.status).toBe(503);
    const body = await readJson(res);
    expect(body.error.code).toBe("internal");
  });
});

describe("auth failure counter hygiene", () => {
  beforeEach(async () => {
    await setupNotify();
  });
  afterEach(() => teardownNotify());

  it("hashes the credential before using it as a KV key (no raw key in key names)", async () => {
    const rawKey = "lin_api_do_not_persist_me_123456";
    // 401 path: an invalid key still counts as a failure.
    mockViewer({ id: SENDER_UID, orgId: ORG_ALLOWED, status: 401 });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, { authorization: rawKey });
    expect(res.status).toBe(401);

    const listed = await workerEnv().NOTIFY_KV.list({ prefix: "authfail:" });
    const names = listed.keys.map((k) => k.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.some((name) => name.includes(rawKey))).toBe(false);
    expect(names).toContain(`authfail:key:${await sha256hex(rawKey)}`);
  });

  // User instruction 2026-12-13: the Linear profile email is unrelated to the delivery
  // address, so the Worker must never even read it. The viewer query is the only place it
  // could enter; an interceptor that only matches an email-free query proves it is gone.
  it("never asks Linear for the profile email", async () => {
    await seedUser(SENDER_UID, SENDER_EMAIL, ORG_ALLOWED, "Agent A");
    const origin = "https://api.linear.app";
    (fetchMock.get(origin) as unknown as { cleanMocks?: () => void }).cleanMocks?.();
    fetchMock
      .get(origin)
      .intercept({
        path: "/graphql",
        method: "POST",
        body: (b: string) => !/email/i.test(b),
      })
      .reply(
        200,
        { data: { viewer: { id: SENDER_UID, name: "Agent A", organization: { id: ORG_ALLOWED, urlKey: "acme" } } } },
        { headers: { "content-type": "application/json" } },
      )
      .persist();

    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    // A query that selected `email` would match no interceptor and fail closed (no network).
    expect(res.status).toBe(200);
    expect((await readJson(res)).data.linearUserId).toBe(SENDER_UID);
  });
});
