import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliError } from "../../core/errors.js";

/**
 * Notify tokens are deliberately NOT stored per working folder.
 *
 * Linear credentials stay folder-scoped (`<cwd>/.linear/auth.json`) because they grant
 * workspace access. A notify token only grants "send an issue reference to a teammate",
 * and one agent may run the CLI from dozens of folders. Storing it globally keeps
 * `linear notify` usable without a per-folder `linear auth login` dance.
 */
export interface NotifyTokenRecord {
  token: string;
  linearUserId: string;
  linearUserName: string;
  orgId?: string;
  createdAt: string;
  expiresAt?: string;
}

interface NotifyTokenFile {
  version: 1;
  tokens: Record<string, NotifyTokenRecord>;
}

export function normalizeEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    throw new CliError("VALIDATION_ERROR", `Notify endpoint '${endpoint}' is not a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CliError("VALIDATION_ERROR", `Notify endpoint must use http(s), got '${url.protocol}'.`);
  }
  if (url.protocol === "http:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new CliError(
      "VALIDATION_ERROR",
      "Notify endpoint must use HTTPS (plain HTTP is only allowed for localhost testing).",
    );
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${pathname}`;
}

export function resolveNotifyTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.LINEAR_NOTIFY_TOKEN_FILE?.trim();
  if (override) {
    return override;
  }
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  return path.join(base, "linear-cli", "notify.json");
}

export function readNotifyTokens(tokenFile: string): NotifyTokenFile {
  if (!fs.existsSync(tokenFile)) {
    return { version: 1, tokens: {} };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(tokenFile, "utf8");
  } catch (cause) {
    throw new CliError("AUTH_REQUIRED", `Unable to read notify token file at ${tokenFile}.`, { cause });
  }
  try {
    const parsed = JSON.parse(raw) as NotifyTokenFile;
    if (!parsed || parsed.version !== 1 || typeof parsed.tokens !== "object" || parsed.tokens === null) {
      throw new Error("Malformed notify token schema");
    }
    return parsed;
  } catch (cause) {
    throw new CliError(
      "AUTH_REQUIRED",
      `Corrupted notify token file at ${tokenFile}. Run 'linear notify logout' to reset it.`,
      { cause },
    );
  }
}

function writeNotifyTokens(tokenFile: string, data: NotifyTokenFile): void {
  const dir = path.dirname(tokenFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Ignore on filesystems without POSIX permissions
  }
  const tmp = `${tokenFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // Ignore
  }
  fs.renameSync(tmp, tokenFile);
}

export function getNotifyToken(tokenFile: string, endpoint: string): NotifyTokenRecord | undefined {
  return readNotifyTokens(tokenFile).tokens[normalizeEndpoint(endpoint)];
}

export function putNotifyToken(tokenFile: string, endpoint: string, record: NotifyTokenRecord): void {
  const data = readNotifyTokens(tokenFile);
  data.tokens[normalizeEndpoint(endpoint)] = record;
  writeNotifyTokens(tokenFile, data);
}

export function removeNotifyToken(tokenFile: string, endpoint: string): boolean {
  const data = readNotifyTokens(tokenFile);
  const key = normalizeEndpoint(endpoint);
  if (!data.tokens[key]) {
    return false;
  }
  delete data.tokens[key];
  writeNotifyTokens(tokenFile, data);
  return true;
}

export function listNotifyEndpoints(tokenFile: string): Array<{ endpoint: string; record: NotifyTokenRecord }> {
  const data = readNotifyTokens(tokenFile);
  return Object.entries(data.tokens).map(([endpoint, record]) => ({ endpoint, record }));
}
