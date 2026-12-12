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
export declare function normalizeEndpoint(endpoint: string): string;
export declare function resolveNotifyTokenPath(env?: NodeJS.ProcessEnv): string;
export declare function readNotifyTokens(tokenFile: string): NotifyTokenFile;
export declare function getNotifyToken(tokenFile: string, endpoint: string): NotifyTokenRecord | undefined;
export declare function putNotifyToken(tokenFile: string, endpoint: string, record: NotifyTokenRecord): void;
export declare function removeNotifyToken(tokenFile: string, endpoint: string): boolean;
export declare function listNotifyEndpoints(tokenFile: string): Array<{
    endpoint: string;
    record: NotifyTokenRecord;
}>;
export {};
