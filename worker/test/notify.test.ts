import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KeyRecord } from "../src/env.js";
import {
  installSendStub,
  mintToken,
  ORG_ALLOWED,
  ORG_OTHER,
  overrideEnv,
  postJson,
  readJson,
  RECIPIENT_EMAIL,
  RECIPIENT_UID,
  SENDER_UID,
  seedRecipient,
  seedUser,
  setupNotify,
  teardownNotify,
  UNREGISTERED_UID,
  workerEnv,
} from "./helpers.js";

async function sha256hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function seedKeyRecord(token: string, overrides: Partial<KeyRecord> = {}): Promise<void> {
  const keyId = await sha256hex(token);
  const record: KeyRecord = {
    linearUserId: SENDER_UID,
    linearUserName: "Agent",
    orgId: ORG_ALLOWED,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
    revoked: false,
    ...overrides,
  };
  await workerEnv().NOTIFY_KV.put(`key:${keyId}`, JSON.stringify(record));
}

describe("POST /notify", () => {
  beforeEach(async () => {
    await setupNotify();
  });
  afterEach(() => teardownNotify());

  it("full flow: mint → send → logout, then the revoked token is rejected", async () => {
    const token = await mintToken();
    await seedRecipient();

    const send = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(send.status).toBe(200);
    const sentBody = await readJson(send);
    expect(sentBody.ok).toBe(true);
    expect(sentBody.data.messageId).toBe("msg-1");
    expect(sentBody.data.to).toBe(RECIPIENT_EMAIL);
    expect(sentBody.data.target).toBe("NIN-123");
    expect(sentBody.data.recipient).toBe(RECIPIENT_UID);
    expect(sentBody.data.channel).toBe("email");

    const logout = await postJson("/notify/logout", {}, { authorization: `Bearer ${token}` });
    expect(logout.status).toBe(200);
    expect((await readJson(logout)).data.revoked).toBe(true);

    const after = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(after.status).toBe(401);
    expect((await readJson(after)).error.code).toBe("token_revoked");
  });

  it("sends the bare ID in Subject/Body and carries the two X-Linear-Notify-* headers", async () => {
    const token = await mintToken();
    await seedRecipient();
    const sent = installSendStub();

    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    const msg = sent[0]!;
    expect(msg.to).toBe(RECIPIENT_EMAIL);
    expect(msg.from).toBe("notify@gee2046.com");
    // Subject and Body contain nothing but the ID: no title, summary, signature, link.
    expect(msg.subject).toBe("NIN-123");
    expect(msg.text).toBe("NIN-123");
    expect(msg.subject).not.toMatch(/http|www\.|@|agent|signature|notify/i);
    expect(msg.text).not.toMatch(/\n|\r/);
    expect(msg.headers?.["X-Linear-Notify-Sender"]).toBe(SENDER_UID);
    expect(msg.headers?.["X-Linear-Notify-Key"]).toMatch(/^[a-f0-9]{8}$/);
  });

  it("accepts a project UUID target and lowercases it", async () => {
    const token = await mintToken();
    await seedRecipient();
    const sent = installSendStub();
    const uuid = "B11245ED-6E9E-4951-887A-2C1C4ABB69F6";
    const res = await postJson(
      "/notify",
      { channel: "email", target: uuid, recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(200);
    expect(sent[0]!.subject).toBe("b11245ed-6e9e-4951-887a-2c1c4abb69f6");
    expect(sent[0]!.text).toBe("b11245ed-6e9e-4951-887a-2c1c4abb69f6");
  });

  it("rejects a cross-org recipient with not_registered", async () => {
    const token = await mintToken();
    await seedRecipient(RECIPIENT_UID, RECIPIENT_EMAIL, ORG_OTHER);
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(403);
    expect((await readJson(res)).error.code).toBe("not_registered");
  });

  it("rejects an unmapped recipient with user_not_mapped", async () => {
    const token = await mintToken();
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: UNREGISTERED_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(404);
    expect((await readJson(res)).error.code).toBe("user_not_mapped");
  });

  it("rejects an unknown token with invalid_token", async () => {
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: "Bearer never-a-real-token" },
    );
    expect(res.status).toBe(401);
    expect((await readJson(res)).error.code).toBe("invalid_token");
  });

  it("rejects an expired token with invalid_token", async () => {
    const token = "expired-token-123";
    await seedKeyRecord(token, { expiresAt: new Date(Date.now() - 10_000).toISOString() });
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(401);
    expect((await readJson(res)).error.code).toBe("invalid_token");
  });

  it("rejects a revoked token with token_revoked", async () => {
    const token = "revoked-token-123";
    await seedKeyRecord(token, { revoked: true });
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(401);
    expect((await readJson(res)).error.code).toBe("token_revoked");
  });

  it("rejects a missing Bearer with missing_token", async () => {
    const res = await postJson("/notify", { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID });
    expect(res.status).toBe(401);
    expect((await readJson(res)).error.code).toBe("missing_token");
  });

  it("rejects a non-email channel with unsupported_channel", async () => {
    const token = await mintToken();
    const res = await postJson(
      "/notify",
      { channel: "sms", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.code).toBe("unsupported_channel");
  });

  it("rejects malformed targets with bad_target (control chars, overlong, garbage)", async () => {
    const token = await mintToken();
    for (const bad of ["NIN-123\r\nBcc: evil@example.com", "A".repeat(80), "not-an-issue", ""]) {
      const res = await postJson(
        "/notify",
        { channel: "email", target: bad, recipient: RECIPIENT_UID },
        { authorization: `Bearer ${token}` },
      );
      expect(res.status).toBe(400);
      expect((await readJson(res)).error.code).toBe("bad_target");
    }
  });

  it("rejects a non-UUID recipient with bad_recipient", async () => {
    const token = await mintToken();
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: "raymond" },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.code).toBe("bad_recipient");
  });

  it("rejects an unverified destination address with recipient_not_verified", async () => {
    const token = await mintToken();
    // Seed a recipient whose address is outside the test allowlist.
    await seedUser(RECIPIENT_UID, "outsider@example.com", ORG_ALLOWED, "Outsider");
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(502);
    expect((await readJson(res)).error.code).toBe("recipient_not_verified");
  });

  it("429s after the per-minute bucket (20) with a Retry-After header and retryAfterMs", async () => {
    const token = await mintToken();
    await seedRecipient();
    for (let i = 0; i < 20; i += 1) {
      const ok = await postJson(
        "/notify",
        { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
        { authorization: `Bearer ${token}` },
      );
      expect(ok.status).toBe(200);
    }
    const limited = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(limited.status).toBe(429);
    const body = await readJson(limited);
    expect(body.error.code).toBe("rate_limited");
    expect(typeof body.error.retryAfterMs).toBe("number");
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("shares one bucket across every active token of the same person (per-person, not per-key)", async () => {
    const token1 = await mintToken();
    const token2 = await mintToken();
    await seedRecipient();
    for (let i = 0; i < 20; i += 1) {
      const ok = await postJson(
        "/notify",
        { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
        { authorization: `Bearer ${token1}` },
      );
      expect(ok.status).toBe(200);
    }
    // token2 belongs to the same person: the shared bucket is already exhausted.
    const limited = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token2}` },
    );
    expect(limited.status).toBe(429);
    expect((await readJson(limited)).error.code).toBe("rate_limited");
  });

  const sendErrorCases: Array<[string, number, string, boolean?]> = [
    ["E_RATE_LIMIT_EXCEEDED", 429, "rate_limited", true],
    ["E_RECIPIENT_SUPPRESSED", 502, "recipient_suppressed"],
    ["E_RECIPIENT_NOT_ALLOWED", 502, "recipient_not_verified"],
    ["E_RECIPIENT_PLAN_RESTRICTED", 502, "recipient_not_verified"],
    ["E_SENDER_NOT_VERIFIED", 502, "email_failed"],
    ["E_UNKNOWN_BOUNDARY", 502, "email_failed"],
  ];

  for (const [code, status, expected, withRetry] of sendErrorCases) {
    it(`maps ${code} → ${status} ${expected}`, async () => {
      const token = await mintToken();
      await seedRecipient();
      overrideEnv({
        SEND_EMAIL: {
          async send() {
            const err = new Error(`send failed: ${code}`) as Error & { code: string };
            err.code = code;
            throw err;
          },
        },
      });
      const res = await postJson(
        "/notify",
        { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
        { authorization: `Bearer ${token}` },
      );
      expect(res.status).toBe(status);
      const body = await readJson(res);
      expect(body.error.code).toBe(expected);
      if (withRetry) {
        expect(typeof body.error.retryAfterMs).toBe("number");
        expect(res.headers.get("retry-after")).toBeTruthy();
      }
    });
  }
});
