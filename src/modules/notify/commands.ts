import { Command } from "commander";
import type { CliContext } from "../../cli/context.js";
import { assertExpectedIdentity } from "../../core/client.js";
import { CliError } from "../../core/errors.js";
import { formatKeyValue } from "../../core/output.js";
import {
  exchangeNotifyToken,
  mapNotifyError,
  revokeNotifyToken,
  sendNotify,
  type NotifySendResult,
} from "./client.js";
import {
  getNotifyToken,
  listNotifyEndpoints,
  normalizeEndpoint,
  putNotifyToken,
  removeNotifyToken,
  resolveNotifyTokenPath,
  type NotifyTokenRecord,
} from "./token-store.js";

const ISSUE_IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TARGET_LENGTH = 64;
const DEFAULT_BACKOFF_MS = [1000, 2000, 5000];

export interface NotifyEmailOptions {
  endpoint?: string;
  timeout?: string;
}

export interface NotifyLoginOptions {
  endpoint?: string;
  force?: boolean;
}

export interface NotifyLogoutOptions {
  endpoint?: string;
  all?: boolean;
}

/**
 * The notify service only ever emails the identifier/UUID it is handed. Validate it
 * strictly here so a stray newline can never reach an SMTP header, and so the endpoint
 * cannot be used as a generic "send any short string" relay.
 */
export function normalizeTarget(raw: string): string {
  const value = raw.trim();
  if (!value) {
    throw new CliError("VALIDATION_ERROR", "Notify target must not be empty.");
  }
  if (value.length > MAX_TARGET_LENGTH) {
    throw new CliError("VALIDATION_ERROR", `Notify target exceeds ${MAX_TARGET_LENGTH} characters.`);
  }
  if (/[\r\n\t]/.test(value)) {
    throw new CliError("VALIDATION_ERROR", "Notify target must not contain control characters.");
  }
  if (UUID.test(value)) {
    return value.toLowerCase();
  }
  if (ISSUE_IDENTIFIER.test(value)) {
    return value.toUpperCase();
  }
  throw new CliError(
    "VALIDATION_ERROR",
    `Notify target '${value}' is neither a Linear issue identifier (e.g. NIN-123) nor a project UUID.`,
  );
}

/**
 * Recipients are Linear user UUIDs, never email addresses and never usernames:
 * UUIDs survive renames and cannot be used to reach an address of the caller's choosing.
 */
export function normalizeRecipient(raw: string): string {
  const value = raw.trim();
  if (!value) {
    throw new CliError("VALIDATION_ERROR", "Notify recipient must not be empty.");
  }
  if (/[\r\n\t]/.test(value)) {
    throw new CliError("VALIDATION_ERROR", "Notify recipient must not contain control characters.");
  }
  if (!UUID.test(value)) {
    throw new CliError(
      "VALIDATION_ERROR",
      `Notify recipient '${value}' is not a Linear user UUID. Use 'linear team members <team> --json' to look up the member UUID.`,
    );
  }
  return value.toLowerCase();
}

function resolveEndpoint(ctx: CliContext, flagEndpoint?: string): string {
  if (flagEndpoint) {
    return normalizeEndpoint(flagEndpoint);
  }
  const fromEnv = ctx.env.LINEAR_NOTIFY_ENDPOINT?.trim();
  if (fromEnv) {
    return normalizeEndpoint(fromEnv);
  }
  const stored = listNotifyEndpoints(resolveNotifyTokenPath(ctx.env));
  if (stored.length === 1) {
    return stored[0]!.endpoint;
  }
  throw new CliError(
    "VALIDATION_ERROR",
    "No notify endpoint configured. Pass '--endpoint <url>', set LINEAR_NOTIFY_ENDPOINT, or run 'linear notify login --endpoint <url>'.",
  );
}

function parseTimeout(raw?: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 60_000) {
    throw new CliError("VALIDATION_ERROR", `Invalid --timeout '${raw}': expected milliseconds between 1 and 60000.`);
  }
  return Math.round(value);
}

/**
 * KV is eventually consistent, so a freshly minted token hash can be unreadable for a short
 * while. Retry with backoff before concluding that the token is invalid.
 */
function resolveBackoff(ctx: CliContext): number[] {
  const raw = ctx.env.LINEAR_NOTIFY_BACKOFF_MS?.trim();
  if (!raw) {
    return DEFAULT_BACKOFF_MS;
  }
  const parsed = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_BACKOFF_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function guardIdentity(ctx: CliContext): Promise<void> {
  const status = await ctx.authService.getStatus(ctx.cwd);
  if (status.binding) {
    assertExpectedIdentity(status.binding, ctx);
  }
}

/**
 * Exchanges the folder's Linear credential for a notify-only token.
 *
 * The Linear key is presented exactly once and never persisted by the service beyond the
 * duration of this call; only the derived token is stored locally.
 */
async function exchangeToken(ctx: CliContext, endpoint: string, timeoutMs?: number): Promise<NotifyTokenRecord> {
  const linearAuthHeader = await ctx.authService.getAuthorizationHeader(ctx.cwd);
  ctx.output.addSecretToRedact(linearAuthHeader.replace(/^Bearer\s+/i, ""));

  const res = await exchangeNotifyToken({
    endpoint,
    linearAuthHeader,
    fetchImpl: ctx.fetchImpl,
    timeoutMs,
  });

  if (res.status !== 200 || !res.result?.token) {
    if (res.status === 401) {
      throw new CliError(
        "AUTH_REQUIRED",
        res.errorCode === "linear_key_revoked" || res.errorCode === "invalid_linear_credential"
          ? "Your Linear credential is no longer valid (revoked or expired). Run 'linear auth login' in this folder."
          : `Notify service could not verify your Linear credential: ${res.errorMessage ?? "unauthorized"}`,
        { details: { notifyCode: res.errorCode } },
      );
    }
    throw mapNotifyError({ status: res.status, code: res.errorCode, message: res.errorMessage });
  }

  const record: NotifyTokenRecord = {
    token: res.result.token,
    linearUserId: res.result.linearUserId,
    linearUserName: res.result.linearUserName,
    createdAt: new Date().toISOString(),
    ...(res.result.orgId ? { orgId: res.result.orgId } : {}),
    ...(res.result.expiresAt ? { expiresAt: res.result.expiresAt } : {}),
  };
  ctx.output.addSecretToRedact(record.token);
  putNotifyToken(resolveNotifyTokenPath(ctx.env), endpoint, record);
  return record;
}

async function sendOnce(
  ctx: CliContext,
  params: { endpoint: string; token: string; target: string; recipient: string; timeoutMs?: number },
) {
  return sendNotify({
    endpoint: params.endpoint,
    token: params.token,
    target: params.target,
    recipient: params.recipient,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: params.timeoutMs,
  });
}

async function deliver(
  ctx: CliContext,
  params: { endpoint: string; target: string; recipient: string; timeoutMs?: number },
): Promise<{ result: NotifySendResult; record: NotifyTokenRecord; reauthenticated: boolean }> {
  const tokenFile = resolveNotifyTokenPath(ctx.env);
  let record = getNotifyToken(tokenFile, params.endpoint);
  if (!record) {
    record = await exchangeToken(ctx, params.endpoint, params.timeoutMs);
  }
  ctx.output.addSecretToRedact(record.token);

  let res = await sendOnce(ctx, { ...params, token: record.token });

  // 401 invalid_token can simply mean "KV has not propagated the new hash yet", so retry the
  // same token with backoff first. Only then assume the token really is gone and re-exchange.
  if (res.status === 401 && (res.errorCode === "invalid_token" || res.errorCode === "missing_token")) {
    for (const delay of resolveBackoff(ctx)) {
      await sleep(delay);
      res = await sendOnce(ctx, { ...params, token: record.token });
      if (!(res.status === 401 && (res.errorCode === "invalid_token" || res.errorCode === "missing_token"))) {
        break;
      }
    }
  }

  let reauthenticated = false;
  if (res.status === 401 && (res.errorCode === "invalid_token" || res.errorCode === "missing_token")) {
    // Token rotated or expired server-side: re-exchange once with the folder's Linear
    // credential, then replay the send. A second failure is reported as-is.
    removeNotifyToken(tokenFile, params.endpoint);
    record = await exchangeToken(ctx, params.endpoint, params.timeoutMs);
    reauthenticated = true;
    res = await sendOnce(ctx, { ...params, token: record.token });
  }

  // token_revoked must NOT be retried or re-exchanged: revocation is an administrative act.
  if (res.status === 503) {
    for (const delay of resolveBackoff(ctx)) {
      await sleep(delay);
      res = await sendOnce(ctx, { ...params, token: record.token });
      if (res.status !== 503) {
        break;
      }
    }
  }

  if (!res.ok || !res.data) {
    throw mapNotifyError({
      status: res.status,
      code: res.errorCode,
      message: res.errorMessage,
      retryAfterMs: res.retryAfterMs,
    });
  }
  return { result: res.data, record, reauthenticated };
}

export function registerNotifyCommands(program: Command, getContext: () => CliContext): void {
  const notify = program
    .command("notify")
    .description("Send a Linear issue/project reference to a teammate through the notify service (email only)");

  notify
    .command("email")
    .description("Deliver an issue identifier or project UUID to a teammate's mapped email address")
    .argument("<target>", "Linear issue identifier (e.g. NIN-123) or project UUID")
    .argument("<linearUserId>", "Recipient's Linear user UUID (see 'linear team members <team> --json')")
    .option("--endpoint <url>", "Notify service base URL (overrides LINEAR_NOTIFY_ENDPOINT)")
    .option("--timeout <ms>", "Per-request timeout in milliseconds (default 10000)")
    .action(async (rawTarget: string, rawRecipient: string, opts: NotifyEmailOptions) => {
      const ctx = getContext();
      const target = normalizeTarget(rawTarget);
      const recipient = normalizeRecipient(rawRecipient);
      const endpoint = resolveEndpoint(ctx, opts.endpoint);
      const timeoutMs = parseTimeout(opts.timeout);

      await guardIdentity(ctx);

      if (ctx.options.dryRun) {
        ctx.output.dryRun("notify.email", { endpoint, channel: "email", target, recipient });
        return;
      }

      const { result, reauthenticated } = await deliver(ctx, { endpoint, target, recipient, timeoutMs });
      ctx.output.success(
        {
          channel: "email",
          endpoint,
          target,
          recipient,
          to: result.to,
          messageId: result.messageId,
          ...(reauthenticated ? { reauthenticated: true } : {}),
        },
        {
          human: () =>
            [
              `Sent ${target} to ${result.to}`,
              `Message ID : ${result.messageId}`,
              ...(reauthenticated ? ["Note       : notify credential was refreshed automatically"] : []),
            ].join("\n"),
        },
      );
    });

  notify
    .command("login")
    .description("Exchange the folder's Linear credential for a notify-only token")
    .option("--endpoint <url>", "Notify service base URL (overrides LINEAR_NOTIFY_ENDPOINT)")
    .option("--force", "Discard any stored token and exchange again")
    .action(async (opts: NotifyLoginOptions) => {
      const ctx = getContext();
      const endpoint = resolveEndpoint(ctx, opts.endpoint);
      await guardIdentity(ctx);

      if (ctx.options.dryRun) {
        ctx.output.dryRun("notify.login", { endpoint });
        return;
      }

      const tokenFile = resolveNotifyTokenPath(ctx.env);
      if (opts.force) {
        removeNotifyToken(tokenFile, endpoint);
      } else if (getNotifyToken(tokenFile, endpoint)) {
        ctx.output.success(
          { endpoint, authenticated: true, reused: true, tokenFile },
          {
            human: formatKeyValue([
              ["Endpoint", endpoint],
              ["Status", "already authenticated (use --force to re-exchange)"],
              ["Token File", tokenFile],
            ]),
          },
        );
        return;
      }

      const record = await exchangeToken(ctx, endpoint);
      ctx.output.success(
        {
          endpoint,
          authenticated: true,
          reused: false,
          linearUserId: record.linearUserId,
          linearUserName: record.linearUserName,
          tokenFile,
        },
        {
          human: formatKeyValue([
            ["Endpoint", endpoint],
            ["Status", "authenticated"],
            ["Linear User", `${record.linearUserName} (${record.linearUserId})`],
            ["Token File", tokenFile],
          ]),
        },
      );
    });

  notify
    .command("status")
    .description("Show stored notify tokens without revealing them")
    .action(async () => {
      const ctx = getContext();
      const tokenFile = resolveNotifyTokenPath(ctx.env);
      const entries = listNotifyEndpoints(tokenFile).map(({ endpoint, record }) => ({
        endpoint,
        linearUserId: record.linearUserId,
        linearUserName: record.linearUserName,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt ?? null,
      }));
      ctx.output.success(
        { tokenFile, endpoints: entries },
        {
          human:
            entries.length === 0
              ? `No notify tokens stored in ${tokenFile}`
              : `${entries
                  .map((e) =>
                    formatKeyValue([
                      ["Endpoint", e.endpoint],
                      ["Linear User", `${e.linearUserName} (${e.linearUserId})`],
                      ["Created At", e.createdAt],
                    ]),
                  )
                  .join("\n\n")}\n\nToken File : ${tokenFile}`,
        },
      );
    });

  notify
    .command("logout")
    .description("Revoke stored notify tokens (server-side) and remove them locally")
    .option("--endpoint <url>", "Only remove the token for this endpoint")
    .option("--all", "Remove tokens for every endpoint")
    .action(async (opts: NotifyLogoutOptions) => {
      const ctx = getContext();
      const tokenFile = resolveNotifyTokenPath(ctx.env);

      if (!opts.all && !opts.endpoint) {
        throw new CliError("VALIDATION_ERROR", "Pass either '--endpoint <url>' or '--all'.");
      }
      if (ctx.options.dryRun) {
        ctx.output.dryRun("notify.logout", { endpoint: opts.endpoint ?? null, all: Boolean(opts.all) });
        return;
      }

      const targets = opts.all
        ? listNotifyEndpoints(tokenFile).map(({ endpoint }) => endpoint)
        : [normalizeEndpoint(opts.endpoint!)];

      const removed: string[] = [];
      const revokeFailures: string[] = [];

      for (const endpoint of targets) {
        const record = getNotifyToken(tokenFile, endpoint);
        if (!record) {
          continue;
        }
        ctx.output.addSecretToRedact(record.token);
        let revoked = false;
        try {
          const res = await revokeNotifyToken({
            endpoint,
            token: record.token,
            fetchImpl: ctx.fetchImpl,
          });
          // 401 means the service already considers it invalid; nothing left to revoke.
          revoked = res.ok || res.status === 401;
        } catch (cause) {
          revoked = false;
        }
        if (!revoked) {
          revokeFailures.push(endpoint);
        }
        if (removeNotifyToken(tokenFile, endpoint)) {
          removed.push(endpoint);
        }
      }

      const warning =
        revokeFailures.length > 0
          ? `Server-side revocation failed for ${revokeFailures.join(", ")}. The token stays valid until it expires; retry 'linear notify logout' when the service is reachable.`
          : undefined;

      ctx.output.success(
        { removed, tokenFile, ...(warning ? { warning } : {}) },
        {
          human: () =>
            [
              removed.length === 0
                ? `No notify token to remove in ${tokenFile}`
                : `Removed notify token(s): ${removed.join(", ")}`,
              ...(warning ? [`Warning: ${warning}`] : []),
            ].join("\n"),
        },
      );
    });
}
