import { CliError } from "../../core/errors.js";
export declare const DEFAULT_NOTIFY_TIMEOUT_MS = 10000;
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
export interface WorkerResponse<T> {
    status: number;
    ok: boolean;
    data?: T;
    errorCode?: string;
    errorMessage?: string;
    retryAfterMs?: number;
}
export declare function exchangeNotifyToken(params: {
    endpoint: string;
    linearAuthHeader: string;
    fetchImpl: typeof fetch;
    timeoutMs?: number;
}): Promise<{
    status: number;
    result?: NotifyAuthResult;
    errorCode?: string;
    errorMessage?: string;
}>;
export declare function sendNotify(params: {
    endpoint: string;
    token: string;
    target: string;
    username: string;
    fetchImpl: typeof fetch;
    timeoutMs?: number;
}): Promise<WorkerResponse<NotifySendResult>>;
/**
 * Worker error codes are deliberately stable strings so that callers (and agents reading
 * `--json`) can branch on them instead of parsing prose.
 */
export declare function mapNotifyError(params: {
    status: number;
    code?: string;
    message?: string;
    retryAfterMs?: number;
}): CliError;
