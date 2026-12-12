import { CliError } from "../../core/errors.js";

export const DEFAULT_NOTIFY_TIMEOUT_MS = 10_000;

export interface NotifyAuthResult {
  token: string;
  linearUserId: string;
  linearUserName: string;
  expiresAt?: string;
}

export interface NotifySendResult {
  messageId: string;
  to: string;
  target: string;
  channel: string;
}

interface WorkerEnvelope<T> {
  ok?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

export interface WorkerResponse<T> {
  status: number;
  ok: boolean;
  data?: T;
  errorCode?: string;
  errorMessage?: string;
  retryAfterMs?: number;
}

function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers?.get?.("retry-after");
  if (!raw) {
    return undefined;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  return undefined;
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<WorkerResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (cause) {
    const err = cause as { name?: string; message?: string };
    const timedOut = err?.name === "AbortError" || err?.name === "TimeoutError";
    throw new CliError(
      "NETWORK_ERROR",
      timedOut
        ? `Notify service did not respond within ${timeoutMs}ms (${url}).`
        : `Unable to reach notify service at ${url}: ${err?.message ?? "network error"}`,
      { cause },
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload: WorkerEnvelope<T> = {};
  if (text.trim().length > 0) {
    try {
      payload = JSON.parse(text) as WorkerEnvelope<T>;
    } catch {
      if (response.ok) {
        throw new CliError(
          "INTERNAL_ERROR",
          `Notify service returned a non-JSON success body (HTTP ${response.status}).`,
        );
      }
      payload = {};
    }
  }

  return {
    status: response.status,
    ok: response.ok && payload.ok !== false,
    data: payload.data,
    errorCode: payload.error?.code,
    errorMessage: payload.error?.message,
    retryAfterMs: parseRetryAfterMs(response),
  };
}

export async function exchangeNotifyToken(params: {
  endpoint: string;
  linearAuthHeader: string;
  fetchImpl: typeof fetch;
  timeoutMs?: number;
}): Promise<{ status: number; result?: NotifyAuthResult; errorCode?: string; errorMessage?: string }> {
  const res = await requestJson<NotifyAuthResult>(
    `${params.endpoint}/notify/auth`,
    {
      method: "POST",
      headers: {
        authorization: params.linearAuthHeader,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ purpose: "linear-notify" }),
    },
    params.fetchImpl,
    params.timeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS,
  );
  return { status: res.status, result: res.data, errorCode: res.errorCode, errorMessage: res.errorMessage };
}

export async function sendNotify(params: {
  endpoint: string;
  token: string;
  target: string;
  username: string;
  fetchImpl: typeof fetch;
  timeoutMs?: number;
}): Promise<WorkerResponse<NotifySendResult>> {
  return requestJson<NotifySendResult>(
    `${params.endpoint}/notify`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${params.token}`,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ channel: "email", target: params.target, username: params.username }),
    },
    params.fetchImpl,
    params.timeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS,
  );
}

/**
 * Worker error codes are deliberately stable strings so that callers (and agents reading
 * `--json`) can branch on them instead of parsing prose.
 */
export function mapNotifyError(params: {
  status: number;
  code?: string;
  message?: string;
  retryAfterMs?: number;
}): CliError {
  const { status, code, message, retryAfterMs } = params;
  const detail = message ? ` ${message}` : "";
  const withCode = (text: string) => (code ? `${text} (${code})${detail}` : `${text}${detail}`);

  if (status === 401) {
    if (code === "linear_key_revoked" || code === "invalid_linear_credential") {
      return new CliError(
        "AUTH_REQUIRED",
        "Your Linear credential is no longer valid (revoked or expired). Run 'linear auth login' in this folder.",
        { details: { notifyCode: code } },
      );
    }
    return new CliError("AUTH_REQUIRED", withCode("Notify service rejected the credential."), {
      details: { notifyCode: code },
    });
  }
  if (status === 403) {
    return new CliError("FORBIDDEN", withCode("Notify service refused this request."), {
      details: { notifyCode: code },
    });
  }
  if (status === 404) {
    return new CliError("NOT_FOUND", withCode("Notify target could not be resolved."), {
      details: { notifyCode: code },
    });
  }
  if (status === 409) {
    return new CliError(
      "OUTCOME_UNKNOWN",
      withCode("Notify service reported a replayed request; treat the delivery as unknown."),
      { details: { notifyCode: code } },
    );
  }
  if (status === 429) {
    return new CliError("RATE_LIMITED", withCode("Notify service is rate limiting this account."), {
      retryAfterMs,
      details: { notifyCode: code },
    });
  }
  if (status === 400) {
    return new CliError("VALIDATION_ERROR", withCode("Notify service rejected the payload."), {
      details: { notifyCode: code },
    });
  }
  if (status >= 500) {
    return new CliError("INTERNAL_ERROR", withCode("Notify service failed to deliver the message."), {
      details: { notifyCode: code, status },
    });
  }
  return new CliError("INTERNAL_ERROR", withCode(`Notify service returned HTTP ${status}.`), {
    details: { notifyCode: code, status },
  });
}
