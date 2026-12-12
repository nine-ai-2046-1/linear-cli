import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExitCode } from "../../src/core/errors.js";
import { createAuthenticatedTestHarness } from "../helpers/cli-harness.js";

const ENDPOINT = "https://notify.example.test";
const API_KEY = "lin_api_test_secret_12345678";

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
    const headers = new Headers(init?.headers as HeadersInit | undefined);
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
  body: { ok: true, data: { token: "ntok_1", linearUserId: "u-1", linearUserName: "raymond" } },
};

const SEND_OK: ScriptedResponse = {
  status: 200,
  body: { ok: true, data: { messageId: "msg-1", to: "raymond@nineai.dev", target: "NIN-123", channel: "email" } },
};

let configHome: string;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  configHome = fs.mkdtempSync(path.join(os.tmpdir(), "linear-notify-cfg-"));
  process.env.XDG_CONFIG_HOME = configHome;
  delete process.env.LINEAR_NOTIFY_TOKEN_FILE;
  delete process.env.LINEAR_NOTIFY_ENDPOINT;
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  delete process.env.XDG_CONFIG_HOME;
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

    const res = await harness.exec(["notify", "email", "nin-123", "@raymond", "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(2);

    expect(calls[0]!.url).toBe(`${ENDPOINT}/notify/auth`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.authorization).toBe(API_KEY);

    expect(calls[1]!.url).toBe(`${ENDPOINT}/notify`);
    expect(calls[1]!.authorization).toBe("Bearer ntok_1");
    expect(calls[1]!.body).toEqual({ channel: "email", target: "NIN-123", username: "raymond" });

    const payload = JSON.parse(res.stdout);
    expect(payload.ok).toBe(true);
    expect(payload.data.to).toBe("raymond@nineai.dev");
    expect(payload.data.messageId).toBe("msg-1");
    // The Linear API key must never be echoed back to the caller.
    expect(res.stdout).not.toContain(API_KEY);

    const stored = JSON.parse(fs.readFileSync(tokenFilePath(), "utf8"));
    expect(stored.tokens[ENDPOINT].token).toBe("ntok_1");
    expect(fs.statSync(tokenFilePath()).mode & 0o777).toBe(0o600);
  });

  it("reuses the stored token on subsequent runs (no second exchange)", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) => (index === 0 ? AUTH_OK : SEND_OK));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    await harness.exec(["notify", "email", "NIN-1", "raymond", "--endpoint", ENDPOINT]);
    expect(calls).toHaveLength(2);

    const second = await harness.exec(["notify", "email", "NIN-2", "raymond", "--endpoint", ENDPOINT]);
    expect(second.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.url).toBe(`${ENDPOINT}/notify`);
  });

  it("re-exchanges and replays once when the service reports an invalid token", async () => {
    const { fetchImpl, calls } = scriptedFetch((call, index) => {
      if (call.url.endsWith("/notify/auth")) {
        return index === 0 ? AUTH_OK : { status: 200, body: { ok: true, data: { token: "ntok_2", linearUserId: "u-1", linearUserName: "raymond" } } };
      }
      return index === 1 ? { status: 401, body: { ok: false, error: { code: "invalid_token", message: "token revoked" } } } : SEND_OK;
    });
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-9", "raymond", "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls.map((c) => c.url)).toEqual([
      `${ENDPOINT}/notify/auth`,
      `${ENDPOINT}/notify`,
      `${ENDPOINT}/notify/auth`,
      `${ENDPOINT}/notify`,
    ]);
    expect(calls[3]!.authorization).toBe("Bearer ntok_2");
    expect(JSON.parse(res.stdout).data.reauthenticated).toBe(true);
  });

  it("surfaces unmapped users as NOT_FOUND without retrying the exchange", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) =>
      index === 0
        ? AUTH_OK
        : { status: 404, body: { ok: false, error: { code: "user_not_mapped", message: "no email mapping" } } },
    );
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-7", "ghost", "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.NOT_FOUND);
    expect(calls).toHaveLength(2);
    const payload = JSON.parse(res.stderr);
    expect(payload.error.code).toBe("NOT_FOUND");
    expect(payload.error.details.notifyCode).toBe("user_not_mapped");
  });

  it("maps rate limiting to RATE_LIMITED with the retry hint", async () => {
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

    const res = await harness.exec(["notify", "email", "NIN-3", "raymond", "--endpoint", ENDPOINT, "--json"]);

    expect(res.code).toBe(ExitCode.RATE_LIMITED);
    expect(JSON.parse(res.stderr).error.code).toBe("RATE_LIMITED");
  });

  it("rejects malformed targets before any network call (header-injection guard)", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    for (const bad of ["NIN-1\r\nBcc: evil@example.com", "not an issue", "", "A".repeat(80)]) {
      const res = await harness.exec(["notify", "email", bad, "raymond", "--endpoint", ENDPOINT]);
      expect(res.code).toBe(ExitCode.VALIDATION_ERROR);
    }
    expect(calls).toHaveLength(0);
  });

  it("accepts a project UUID and lowercases it", async () => {
    const { fetchImpl, calls } = scriptedFetch((_call, index) => (index === 0 ? AUTH_OK : SEND_OK));
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const uuid = "B11245ED-6E9E-4951-887A-2C1C4ABB69F6";
    const res = await harness.exec(["notify", "email", uuid, "raymond", "--endpoint", ENDPOINT]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls[1]!.body).toEqual({
      channel: "email",
      target: "b11245ed-6e9e-4951-887a-2c1c4abb69f6",
      username: "raymond",
    });
  });

  it("does not send anything in --dry-run mode", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-5", "raymond", "--endpoint", ENDPOINT, "--dry-run"]);

    expect(res.code).toBe(ExitCode.SUCCESS);
    expect(calls).toHaveLength(0);
    expect(res.stdout).toContain("[DRY-RUN]");
  });

  it("supports login --force, status, and logout --all", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => AUTH_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const login = await harness.exec(["notify", "login", "--endpoint", ENDPOINT, "--force", "--json"]);
    expect(login.code).toBe(ExitCode.SUCCESS);
    expect(JSON.parse(login.stdout).data.authenticated).toBe(true);
    expect(calls).toHaveLength(1);

    const status = await harness.exec(["notify", "status", "--json"]);
    expect(status.code).toBe(ExitCode.SUCCESS);
    expect(JSON.parse(status.stdout).data.endpoints[0].endpoint).toBe(ENDPOINT);

    const logout = await harness.exec(["notify", "logout", "--all", "--json"]);
    expect(logout.code).toBe(ExitCode.SUCCESS);
    expect(JSON.parse(logout.stdout).data.removed).toEqual([ENDPOINT]);

    const after = await harness.exec(["notify", "status", "--json"]);
    expect(JSON.parse(after.stdout).data.endpoints).toEqual([]);
  });

  it("fails with VALIDATION_ERROR when no endpoint is configured", async () => {
    const { fetchImpl, calls } = scriptedFetch(() => SEND_OK);
    const harness = await createAuthenticatedTestHarness({}, { fetchImpl });
    cleanups.push(harness.cleanup);

    const res = await harness.exec(["notify", "email", "NIN-1", "raymond"]);
    expect(res.code).toBe(ExitCode.VALIDATION_ERROR);
    expect(calls).toHaveLength(0);
  });
});
