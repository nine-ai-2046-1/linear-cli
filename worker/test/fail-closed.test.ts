import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mintToken,
  overrideEnv,
  postJson,
  readJson,
  RECIPIENT_UID,
  setupNotify,
  teardownNotify,
} from "./helpers.js";

/** A KV stub that throws on every operation: exercises the fail-closed catch. */
function brokenKv(): KVNamespace {
  const thrower = async (): Promise<never> => {
    throw new Error("KV unavailable");
  };
  return {
    get: thrower,
    put: thrower,
    delete: thrower,
    list: async () => ({ keys: [] }),
  } as unknown as KVNamespace;
}

describe("fail-closed: any KV exception returns 503 internal, never a fallback", () => {
  beforeEach(async () => {
    await setupNotify();
  });
  afterEach(() => teardownNotify());

  it("POST /notify/auth fails closed when KV is unavailable", async () => {
    overrideEnv({ NOTIFY_KV: brokenKv() });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    expect(res.status).toBe(503);
    expect((await readJson(res)).error.code).toBe("internal");
  });

  it("POST /notify fails closed when the token record read throws", async () => {
    const token = await mintToken();
    overrideEnv({ NOTIFY_KV: brokenKv() });
    const res = await postJson(
      "/notify",
      { channel: "email", target: "NIN-123", recipient: RECIPIENT_UID },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(503);
    expect((await readJson(res)).error.code).toBe("internal");
  });

  it("POST /notify/logout fails closed when KV is unavailable", async () => {
    const token = await mintToken();
    overrideEnv({ NOTIFY_KV: brokenKv() });
    const res = await postJson("/notify/logout", {}, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(503);
    expect((await readJson(res)).error.code).toBe("internal");
  });

  it("does not echo the underlying KV error message", async () => {
    overrideEnv({ NOTIFY_KV: brokenKv() });
    const res = await postJson("/notify/auth", { purpose: "linear-notify" }, {
      authorization: "lin_api_test_secret",
    });
    const body = await readJson(res);
    expect(JSON.stringify(body)).not.toContain("KV unavailable");
  });
});
