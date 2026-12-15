import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExitCode } from "../../src/core/errors.js";
import { createAuthenticatedTestHarness } from "../helpers/cli-harness.js";

const ENDPOINT = "https://notify.example.test";
const API_KEY = "lin_api_test_secret_12345678";
const RECIPIENT = "3f2c1d4e-5a6b-7c8d-9e0f-1a2b3c4d5e6f";

interface RecordedCall {
  url: string;
  method: string;
  authorization: string;
  body: unknown;
}

interface ScriptedResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

function scriptedFetch(
  handler: (call: RecordedCall, index: number) => ScriptedResponse,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers as Record<string, string> | undefined);
    const recorded: RecordedCall = {
      url,
      method: init?.method ?? "GET",
      authorization: headers.get("authorization") ?? "",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(recorded);
    const scripted = handler(recorded, calls.length - 1);
    return new Response(JSON.stringify(scripted.body), {
      status: scripted.status,
      headers: { "content-type": "application/json", ...(scripted.headers ?? {}) },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const AUTH_OK: ScriptedResponse = {
  status: 200,
  body: {
    ok: true,
    data: { token: "ntok_1", linearUserId: "u-1", linearUserName: "raymond", orgId: "org-1" },
  },
};

const SEND_OK: ScriptedResponse = {
  status: 200,
  body: {
    ok: true,
    data: {
      messageId: "msg-1",
      to: "agent-a@gee2046.com",
      target: "NIN-123",
      recipient: RECIPIENT,
      channel: "email",
    },
  },
};

let configHome: string;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  configHome = fs.mkdtempSync(path.join(os.tmpdir(), "linear-notify-cfg-"));
  process.env.XDG_CONFIG_HOME = configHome;
  // Keep the KV-propagation backoff out of the test runtime.
  process.env.LINEAR_NOTIFY_BACKOFF_MS = "0,0,0";
  delete process.env.LINEAR_NOTIFY_TOKEN_FILE;
  delete process.env.LINEAR_NOTIFY_ENDPOINT;
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.LINEAR_NOTIFY_BACKOFF_MS;
  fs.rmSync(configHome, { recursive: true, force: true });
});

function tokenFilePath(): string {
  return path.join(configHome, "linear-cli", "notify.json");
}

describe("Section 8 notify (email delivery through the notify service)", () => {
  it("exchanges the folder Linear credential once, then sends the bare issue identifier", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) => (index === 0 ? AUTH_OK : SEND_OK));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec([
      "notify",
      "email",
      "nin-123",
      RECIPIENT.toUpperCase(),
      "--endpoint",
      ENDPOINT,
      "--json",
    ]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(2);

    expect(calls[0]!.url).toBe(`${ENDPOINT}/notify/auth`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.authorization).toBe(API_KEY);

    expect(calls[1]!.url).toBe(`${ENDPOINT}/notify`);
    expect(calls[1]!.authorization).toBe("Bearer ntok_1");
    // Recipient is a Linear user UUID, normalised to lower case. No username, no email.
    expect(calls[1]!.body).toEqual({ channel: "email", target: "NIN-123", recipient: RECIPIENT });

    const payload = JSON.parse(res.stdout);
    expect(payload.ok).toBe(true);
    expect(payload.data.to).toBe("agent-a@gee2046.com");
    expect(payload.data.recipient).toBe(RECIPIENT);
    expect(payload.data.messageId).toBe("msg-1");
    // The Linear API key must never be echoed back to the caller.
    expect(res.stdout).not.toContain(API_KEY);

    const stored = JSON.parse(fs.readFileSync(tokenFilePath(), "utf8"));
    expect(stored.tokens[ENDPOINT].token).toBe("ntok_1");
    expect(stored.tokens[ENDPOINT].orgId).toBe("org-1");
    expect(fs.statSync(tokenFilePath()).mode & 0o777).toBe(0o600);
  });

  it("reuses the stored token on subsequent runs (no second exchange)", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) => (index === 0 ? AUTH_OK : SEND_OK));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    await harness.exec(["notify", "email", "NIN-1", RECIPIENT, "--endpoint", ENDPOINT]);
    expect(calls).toHaveLength(2);

    const second = await harness.exec(["notify", "email", "NIN-2", RECIPIENT, "--endpoint", ENDPOINT]);
    expect(second.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.url).toBe(`${ENDPOINT}/notify`);
  });

  it("re-exchanges and replays once when the service reports an invalid token", async () => {
    let authCount = 0;
    let notifyCount = 0;
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith("/notify/auth")) {
        authCount += 1;
        return authCount === 1
          ? AUTH_OK
          : {
              status: 200,
              body: { ok: true, data: { token: "ntok_2", linearUserId: "u-1", linearUserName: "raymond" } },
            };
      }
      notifyCount += 1;
      // Initial send plus the three backoff retries all report an unknown token.
      return notifyCount <= 4
        ? { status: 401, body: { ok: false, error: { code: "invalid_token", message: "unknown token" } } }
        : SEND_OK;
    });
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-9", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    // One auth (mint) + one failed send + three backoff retries + auth again + one send.
    expect(calls.map((c) => c.url)).toEqual([
      `${ENDPOINT}/notify/auth`,
      `${ENDPOINT}/notify`,
      `${ENDPOINT}/notify`,
      `${ENDPOINT}/notify`,
      `${ENDPOINT}/notify`,
      `${ENDPOINT}/notify/auth`,
      `${ENDPOINT}/notify`,
    ]);
    expect(calls.at(-1)!.authorization).toBe("Bearer ntok_2");
    expect(JSON.parse(res.stdout).data.reauthenticated).toBe(true);
  });

  it("never resurrects a revoked token: token_revoked fails without re-exchange", async () => {
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith("/notify/auth")) {
        return AUTH_OK;
      }
      return { status: 401, body: { ok: false, error: { code: "token_revoked", message: "revoked" } } };
    });
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    // Prime a stored token so the send path uses it directly.
    const login = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--json"]);
    expect(login.code).toBe(ExitCode.SUCCESS);
    const callsAfterLogin = calls.length;

    const res = await harness.exec(["notify", "email", "NIN-4", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.AUTH_REQUIRED);
    const authCalls = calls.slice(callsAfterLogin).filter((c) => c.url.endsWith("/notify/auth"));
    expect(authCalls).toHaveLength(0);
    expect(calls.slice(callsAfterLogin).every((c) => c.url.endsWith("/notify"))).toBe(true);
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("token_revoked");
  });

  it("surfaces unmapped recipients as NOT_FOUND without retrying the exchange", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : { status: 404, body: { ok: false, error: { code: "user_not_mapped", message: "no email mapping" } } },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-7", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.NOT_FOUND);
    expect(calls).toHaveLength(2);
    const payload = JSON.parse(res.stderr);
    expect(payload.error.code).toBe("NOT_FOUND");
    expect(payload.error.details.notifyCode).toBe("user_not_mapped");
  });

  it("reports an unregistered workspace as FORBIDDEN", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => ({
      status: 403,
      body: { ok: false, error: { code: "workspace_not_allowed", message: "not allowed" } },
    }));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.FORBIDDEN);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("workspace_not_allowed");
  });

  it("distinguishes delivery failures from internal errors", async () => {
    const { fetchImpl } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : {
            status: 502,
            body: { ok: false, error: { code: "recipient_not_verified", message: "not a destination" } },
          },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-8", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.DELIVERY_FAILED);
    expect(JSON.parse(res.stderr).error.code).toBe("DELIVERY_FAILED");
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("recipient_not_verified");
  });

  it("maps rate limiting to RATE_LIMITED and exposes retryAfterMs to --json callers (F-1)", async () => {
    const { fetchImpl } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : {
            status: 429,
            headers: { "retry-after": "30" },
            body: { ok: false, error: { code: "rate_limited", message: "slow down" } },
          },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-3", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.RATE_LIMITED);
    const payload = JSON.parse(res.stderr);
    expect(payload.error.code).toBe("RATE_LIMITED");
    // The agent must be able to read the wait time from the JSON, not from prose.
    expect(payload.error.retryAfterMs).toBe(30000);
    expect(payload.error.details.notifyCode).toBe("rate_limited");
  });

  it("shows the retry hint in human output too (F-1)", async () => {
    const { fetchImpl } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : {
            status: 429,
            headers: { "retry-after": "12" },
            body: { ok: false, error: { code: "rate_limited", message: "slow down" } },
          },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-3", RECIPIENT, "--endpoint", ENDPOINT]);

    expect(res.code).toBe(ExitCode.RATE_LIMITED);
    expect(res.stderr).toContain("Error [RATE_LIMITED]");
    expect(res.stderr).toContain("Retry after: 12000ms");
  });

  it("treats a 409 replay acknowledgement as OUTCOME_UNKNOWN, not as success", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : { status: 409, body: { ok: false, error: { code: "replayed_request", message: "seen before" } } },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-10", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.OUTCOME_UNKNOWN);
    expect(calls).toHaveLength(2);
    const payload = JSON.parse(res.stderr);
    expect(payload.error.code).toBe("OUTCOME_UNKNOWN");
    expect(payload.error.details.notifyCode).toBe("replayed_request");
  });

  it("backs off on 503 and succeeds once the service recovers", async () => {
    let notifyCount = 0;
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith("/notify/auth")) {
        return AUTH_OK;
      }
      notifyCount += 1;
      return notifyCount <= 2
        ? { status: 503, body: { ok: false, error: { code: "unavailable", message: "try later" } } }
        : SEND_OK;
    });
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-11", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(notifyCount).toBe(3);
    expect(calls).toHaveLength(4);
    expect(JSON.parse(res.stdout).data.messageId).toBe("msg-1");
  });

  it("gives up with INTERNAL_ERROR when every 503 retry fails", async () => {
    let notifyCount = 0;
    const { fetchImpl } = scriptedFetch((call) => {
      if (call.url.endsWith("/notify/auth")) {
        return AUTH_OK;
      }
      notifyCount += 1;
      return { status: 503, body: { ok: false, error: { code: "unavailable", message: "try later" } } };
    });
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-12", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    // One initial attempt plus the three configured backoff retries.
    expect(notifyCount).toBe(4);
    expect(res.code).toBe(ExitCode.INTERNAL_ERROR);
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("unavailable");
  });

  it("reports an unreachable service as NETWORK_ERROR", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-13", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.NETWORK_ERROR);
    expect(JSON.parse(res.stderr).error.code).toBe("NETWORK_ERROR");
  });

  it("tells the agent to re-authenticate with Linear when the exchange key is revoked", async () => {
    const { fetchImpl } = scriptedFetch(() => ({
      status: 401,
      body: { ok: false, error: { code: "linear_key_revoked", message: "revoked" } },
    }));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--force", "--json"]);

    expect(res.code).toBe(ExitCode.AUTH_REQUIRED);
    const payload = JSON.parse(res.stderr);
    expect(payload.error.details.notifyCode).toBe("linear_key_revoked");
    expect(payload.error.message).toContain("linear auth login");
  });

  it("reports an unregistered sender as FORBIDDEN without minting a token", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => ({
      status: 403,
      body: { ok: false, error: { code: "not_registered", message: "no mailbox" } },
    }));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--force", "--json"]);

    expect(res.code).toBe(ExitCode.FORBIDDEN);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("not_registered");
    // No token may be persisted when the exchange was refused.
    const tokens = fs.existsSync(tokenFilePath())
      ? JSON.parse(fs.readFileSync(tokenFilePath(), "utf8")).tokens
      : {};
    expect(tokens).toEqual({});
  });

  it("reports a suppressed recipient as DELIVERY_FAILED and refuses to pretend it sent", async () => {
    const { fetchImpl } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : { status: 502, body: { ok: false, error: { code: "recipient_suppressed", message: "bounced" } } },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-14", RECIPIENT, "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.DELIVERY_FAILED);
    expect(JSON.parse(res.stderr).error.details.notifyCode).toBe("recipient_suppressed");
  });

  it("rejects malformed targets before any network call (header-injection guard)", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    for (const bad of ["NIN-1\r\nBcc: evil@example.com", "not an issue", "", "A".repeat(80)]) {
      const res = await harness.exec(["notify", "email", bad, RECIPIENT, "--endpoint", ENDPOINT]);
      expect(res.code).toBe(ExitCode.VALIDATION_ERROR);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects a username or email as recipient and points to the member lookup", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    for (const bad of ["raymond", "@raymond", "raymond@gee2046.com", RECIPIENT.replace("-", "")]) {
      const res = await harness.exec(["notify", "email", "NIN-1", bad, "--endpoint", ENDPOINT]);
      expect(res.code).toBe(ExitCode.VALIDATION_ERROR);
      expect(res.stderr).toContain("linear team members");
    }
    expect(calls).toHaveLength(0);
  });

  it("accepts a project UUID and lowercases it", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) => (index === 0 ? AUTH_OK : SEND_OK));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const uuid = "B11245ED-6E9E-4951-887A-2C1C4ABB69F6";
    const res = await harness.exec(["notify", "email", uuid, RECIPIENT, "--endpoint", ENDPOINT]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls[1]!.body).toEqual({
      channel: "email",
      target: "b11245ed-6e9e-4951-887a-2c1c4abb69f6",
      recipient: RECIPIENT,
    });
  });

  it("reports a timed-out send as OUTCOME_UNKNOWN instead of inviting a retry", async () => {
    let callIndex = 0;
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      callIndex += 1;
      if (url.endsWith("/notify/auth")) {
        return Promise.resolve(
          new Response(JSON.stringify(AUTH_OK.body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }) as unknown as typeof fetch;

    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec([
      "notify",
      "email",
      "NIN-6",
      RECIPIENT,
      "--endpoint",
      ENDPOINT,
      "--timeout",
      "50",
      "--json",
    ]);

    expect(callIndex).toBe(2);
    expect(res.code).toBe(ExitCode.OUTCOME_UNKNOWN);
    expect(JSON.parse(res.stderr).error.code).toBe("OUTCOME_UNKNOWN");
  });

  it("does not send anything in --dry-run mode", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-5", RECIPIENT, "--endpoint", ENDPOINT, "--dry-run"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(0);
    expect(res.stdout).toContain("[DRY-RUN]");
  });

  it("revokes server-side before dropping the local token on logout", async () => {
    const { fetchImpl, calls } = scriptedFetch((call) =>
      call.url.endsWith("/notify/logout") ? { status: 200, body: { ok: true, data: { revoked: true } } } : AUTH_OK,
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const login = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--force", "--json"]);
    expect(login.code).toBe(ExitCode.SUCCESS);

    const logout = await harness.exec(["notify", "logout", "--all", "--json"]);
    expect(logout.code).toBe(ExitCode.SUCCESS);
    const revoke = calls.find((c) => c.url.endsWith("/notify/logout"));
    expect(revoke?.authorization).toBe("Bearer ntok_1");
    expect(JSON.parse(logout.stdout).data.removed).toEqual([ENDPOINT]);

    const after = await harness.exec(["notify", "status", "--json"]);
    expect(JSON.parse(after.stdout).data.endpoints).toEqual([]);
  });

  it("warns when server-side revocation fails but still clears the local file", async () => {
    const { fetchImpl } = scriptedFetch((call) =>
      call.url.endsWith("/notify/logout")
        ? { status: 500, body: { ok: false, error: { code: "internal", message: "boom" } } }
        : AUTH_OK,
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--force", "--json"]);
    const logout = await harness.exec(["notify", "logout", "--all", "--json"]);

    expect(logout.code).toBe(ExitCode.SUCCESS);
    const payload = JSON.parse(logout.stdout);
    expect(payload.data.removed).toEqual([ENDPOINT]);
    expect(payload.data.warning).toContain("Server-side revocation failed");
    expect(fs.existsSync(tokenFilePath())).toBe(true);
    expect(JSON.parse(fs.readFileSync(tokenFilePath(), "utf8")).tokens).toEqual({});
  });

  it("fails with VALIDATION_ERROR when no endpoint is configured", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-1", RECIPIENT]);
    expect(res.code).toBe(ExitCode.VALIDATION_ERROR);
    expect(calls).toHaveLength(0);
  });
});
