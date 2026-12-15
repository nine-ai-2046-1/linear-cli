import { Command } from "commander";
import type { CliContext } from "../../cli/context.js";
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
export declare function normalizeTarget(raw: string): string;
/**
 * Recipients are Linear user UUIDs, never email addresses and never usernames:
 * UUIDs survive renames and cannot be used to reach an address of the caller's choosing.
 */
export declare function normalizeRecipient(raw: string): string;
export declare function registerNotifyCommands(program: Command, getContext: () => CliContext): void;
