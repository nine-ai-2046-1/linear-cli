/**
 * Test-only env override registry.
 *
 * In production, handlers always read the real `env` bindings passed by the runtime.
 * When no override is registered (the production default), `resolveEnv` returns the
 * original env unchanged, so this seam has zero effect at runtime.
 *
 * Tests register per-test overrides for collaborators that miniflare cannot emulate
 * (SEND_EMAIL) or that need fault injection (a throwing NOTIFY_KV), without touching
 * the production binding wiring.
 */
import type { Env } from "./env.js";

let override: Partial<Env> | undefined;

export function setEnvOverride(next: Partial<Env> | undefined): void {
  override = next;
}

export function resolveEnv(env: Env): Env {
  if (override === undefined) return env;
  return { ...env, ...override } as Env;
}
