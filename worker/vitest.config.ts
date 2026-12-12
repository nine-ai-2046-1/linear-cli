import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

/**
 * Runs the Worker under real workerd via @cloudflare/vitest-pool-workers:
 * real KV storage, real Durable Object actor isolation, outbound fetch intercepted
 * offline with fetchMock. No network access during the run.
 *
 * Bindings below are test-only; production values live in wrangler.jsonc `vars`.
 */
export default defineWorkersConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    poolOptions: {
      workers: {
        main: "./src/index.ts",
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            ALLOWED_ORG_IDS: "org-allowed-1",
            ALLOWED_DESTINATION_ADDRESSES:
              "agent-a@gee2046.com,agent-b@gee2046.com",
          },
        },
      },
    },
  },
});
