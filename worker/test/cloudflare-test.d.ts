/**
 * Ambient declarations for the `cloudflare:test` module provided by
 * @cloudflare/vitest-pool-workers at runtime. Only the surface this suite uses is typed.
 */
declare module "cloudflare:test" {
  export const env: Record<string, unknown>;
  export const SELF: Fetcher;

  interface MockReplyOptions {
    headers?: Record<string, string>;
  }
  interface MockChain {
    reply(statusCode: number, data?: unknown, responseOptions?: MockReplyOptions): MockChain;
    replyWithError(error: Error): MockChain;
    persist(): MockChain;
  }
  interface Interceptable {
    intercept(options: {
      path: string | RegExp | ((p: string) => boolean);
      method?: string | RegExp | ((m: string) => boolean);
      body?: string | RegExp | ((body: string) => boolean);
    }): MockChain;
    cleanMocks?: () => void;
  }
  export class MockAgent {
    get(origin: string | RegExp | ((origin: string) => boolean)): Interceptable;
    activate(): void;
    deactivate(): void;
    disableNetConnect(): void;
    enableNetConnect(host?: string | RegExp): void;
  }
  export const fetchMock: MockAgent;

  /** Runs `callback` inside a Durable Object instance (pool-workers runtime helper). */
  export function runInDurableObject<O extends object, R>(
    stub: DurableObjectStub,
    callback: (instance: O, state: DurableObjectState) => R | Promise<R>,
  ): Promise<R>;
}
