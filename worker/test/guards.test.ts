import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { setupNotify, teardownNotify } from "./helpers.js";

function hasCorsHeader(res: Response): boolean {
  for (const key of res.headers.keys()) {
    if (key.toLowerCase().startsWith("access-control-")) return true;
  }
  return false;
}

describe("endpoint guards (POST-only, JSON-only, no CORS)", () => {
  beforeEach(async () => {
    await setupNotify();
  });
  afterEach(() => teardownNotify());

  it("GET on every notify path returns 405", async () => {
    for (const path of ["/notify", "/notify/auth", "/notify/logout"]) {
      const res = await SELF.fetch(`https://notify.local${path}`, { method: "GET" });
      expect(res.status).toBe(405);
    }
  });

  it("OPTIONS preflight returns 405 (no CORS preflight handling)", async () => {
    const res = await SELF.fetch("https://notify.local/notify", { method: "OPTIONS" });
    expect(res.status).toBe(405);
  });

  it("emits zero Access-Control-* headers on every response", async () => {
    const probes = [
      SELF.fetch("https://notify.local/notify", { method: "GET" }),
      SELF.fetch("https://notify.local/notify/auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      SELF.fetch("https://notify.local/notify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    ];
    for (const p of probes) {
      const res = await p;
      expect(hasCorsHeader(res)).toBe(false);
    }
  });

  it("POST without content-type returns 415", async () => {
    const res = await SELF.fetch("https://notify.local/notify/auth", {
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unsupported_media_type");
  });

  it("POST with a non-JSON content-type returns 415", async () => {
    const res = await SELF.fetch("https://notify.local/notify/auth", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    expect(res.status).toBe(415);
  });

  it("POST to an unknown path returns 404", async () => {
    const res = await SELF.fetch("https://notify.local/unknown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
