import { describe, expect, it } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";

const ns = env.RATE_LIMITER as DurableObjectNamespace;

async function consume(uid: string, now: number): Promise<{ allowed: boolean; reason?: string; retryAfterMs?: number }> {
  const stub = ns.get(ns.idFromName(uid));
  const res = await stub.fetch("https://limiter.local/consume", {
    method: "POST",
    body: JSON.stringify({ now }),
  });
  return res.json();
}

// Fixed epoch at 2024-01-01T00:00:00Z: advancing 200 minutes stays inside the same UTC day.
const T0 = 1_704_067_200_000;

describe("RateLimiter Durable Object (per-person atomic buckets)", () => {
  it("allows 20 requests/minute then denies the 21st with reason minute", async () => {
    const uid = "rl-minute-user";
    for (let i = 0; i < 20; i += 1) {
      expect(await consume(uid, T0)).toEqual(expect.objectContaining({ allowed: true }));
    }
    const denied = await consume(uid, T0);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("minute");
    expect(typeof denied.retryAfterMs).toBe("number");
  });

  it("resets the minute bucket when the clock moves into a new minute", async () => {
    const uid = "rl-newminute-user";
    for (let i = 0; i < 20; i += 1) {
      expect(await consume(uid, T0)).toEqual(expect.objectContaining({ allowed: true }));
    }
    expect((await consume(uid, T0)).allowed).toBe(false);
    // One minute later: minute bucket reset, request allowed again.
    expect(await consume(uid, T0 + 60_000)).toEqual(expect.objectContaining({ allowed: true }));
  });

  it("allows 200 requests/day then denies with reason day", async () => {
    const uid = "rl-day-user";
    let now = T0;
    for (let i = 0; i < 200; i += 1) {
      expect(await consume(uid, now)).toEqual(expect.objectContaining({ allowed: true }));
      now += 60_000; // advance one minute per request to dodge the minute bucket
    }
    const denied = await consume(uid, now);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("day");
    expect(typeof denied.retryAfterMs).toBe("number");
  });

  it("keeps buckets independent per person", async () => {
    const a = "rl-person-a";
    const b = "rl-person-b";
    for (let i = 0; i < 20; i += 1) {
      expect(await consume(a, T0)).toEqual(expect.objectContaining({ allowed: true }));
    }
    expect((await consume(a, T0)).allowed).toBe(false);
    // Person B's bucket is untouched despite person A being exhausted.
    expect(await consume(b, T0)).toEqual(expect.objectContaining({ allowed: true }));
  });

  // Workers Free plan can only create/access SQLite-backed Durable Objects, so the
  // class must be declared with `new_sqlite_classes` in wrangler.jsonc. If that ever
  // regresses to `new_classes` this assertion fails locally instead of on deploy day.
  it("is a SQLite-backed Durable Object (Workers Free requirement)", async () => {
    const stub = ns.get(ns.idFromName("rl-storage-backend-probe"));
    await runInDurableObject(stub, (_instance, state) => {
      expect(typeof state.storage.sql?.exec).toBe("function");
    });
  });
});
