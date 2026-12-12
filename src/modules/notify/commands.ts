import { Command } from "commander";
import type { CliContext } from "../../cli/context.js";
import { assertExpectedIdentity } from "../../core/client.js";
import { CliError } from "../../core/errors.js";
import { formatKeyValue } from "../../core/output.js";
import { exchangeNotifyToken, mapNotifyError, sendNotify, type NotifySendResult } from "./client.js";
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
const MAX_USERNAME_LENGTH = 120;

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

export function normalizeUsername(raw: string): string {
  const value = raw.trim().replace(/^@+/, "");
  if (!value) {
    throw new CliError("VALIDATION_ERROR", "Notify username must not be empty.");
  }
  if (value.length > MAX_USERNAME_LENGTH) {
    throw new CliError("VALIDATION_ERROR", `Notify username exceeds ${MAX_USERNAME_LENGTH} characters.`);
  }
  if (/[\r\n\t]/.test(value)) {
    throw new CliError("VALIDATION_ERROR", "Notify username must not contain control characters.");
  }
  return value;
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
        res.errorCode === "linear_key_revoked"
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
    ...(res.result.expiresAt ? { expiresAt: res.result.expiresAt } : {}),
  };
  ctx.output.addSecretToRedact(record.token);
  putNotifyToken(resolveNotifyTokenPath(ctx.env), endpoint, record);
  return record;
}

async function deliver(
  ctx: CliContext,
  params: { endpoint: string; target: string; username: string; timeoutMs?: number },
): Promise<{ result: NotifySendResult; record: NotifyTokenRecord; reauthenticated: boolean }> {
  const tokenFile = resolveNotifyTokenPath(ctx.env);
  let record = getNotifyToken(tokenFile, params.endpoint);
  if (!record) {
    record = await exchangeToken(ctx, params.endpoint, params.timeoutMs);
  }
  ctx.output.addSecretToRedact(record.token);

  let res = await sendNotify({
    endpoint: params.endpoint,
    token: record.token,
    target: params.target,
    username: params.username,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: params.timeoutMs,
  });

  let reauthenticated = false;
  if (res.status === 401 && (res.errorCode === "invalid_token" || res.errorCode === "missing_token")) {
    // Token rotated or revoked server-side: silently re-exchange once with the folder's
    // Linear credential, then replay the send. A second failure is reported as-is.
    removeNotifyToken(tokenFile, params.endpoint);
    record = await exchangeToken(ctx, params.endpoint, params.timeoutMs);
    reauthenticated = true;
    res = await sendNotify({
      endpoint: params.endpoint,
      token: record.token,
      target: params.target,
      username: params.username,
      fetchImpl: ctx.fetchImpl,
      timeoutMs: params.timeoutMs,
    });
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
    .argument("<username>", "Linear username whose mapped email address receives the message")
    .option("--endpoint <url>", "Notify service base URL (overrides LINEAR_NOTIFY_ENDPOINT)")
    .option("--timeout <ms>", "Per-request timeout in milliseconds (default 10000)")
    .action(async (rawTarget: string, rawUsername: string, opts: NotifyEmailOptions) => {
      const ctx = getContext();
      const target = normalizeTarget(rawTarget);
      const username = normalizeUsername(rawUsername);
      const endpoint = resolveEndpoint(ctx, opts.endpoint);
      const timeoutMs = parseTimeout(opts.timeout);

      await guardIdentity(ctx);

      if (ctx.options.dryRun) {
        ctx.output.dryRun("notify.email", { endpoint, channel: "email", target, username });
        return;
      }

      const { result, reauthenticated } = await deliver(ctx, { endpoint, target, username, timeoutMs });
      ctx.output.success(
        {
          channel: "email",
          endpoint,
          target,
          username,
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
    .description("Remove stored notify tokens")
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

      const removed: string[] = [];
      if (opts.all) {
        for (const { endpoint } of listNotifyEndpoints(tokenFile)) {
          if (removeNotifyToken(tokenFile, endpoint)) {
            removed.push(endpoint);
          }
        }
      } else {
        const endpoint = normalizeEndpoint(opts.endpoint!);
        if (removeNotifyToken(tokenFile, endpoint)) {
          removed.push(endpoint);
        }
      }

      ctx.output.success(
        { removed, tokenFile },
        {
          human:
            removed.length === 0
              ? `No notify token to remove in ${tokenFile}`
              : `Removed notify token(s): ${removed.join(", ")}`,
        },
      );
    });
}
