/**
 * Per-person atomic rate limiter (Durable Object).
 *
 * One actor per `linearUserId`. All active tokens held by the same person share the same
 * bucket: minting a new token must not reset quota (design.md §3.2 step 7, guard 9).
 * Limits: 200 requests/day, 20 requests/minute (UTC).
 *
 * The actor is single-threaded, so read-check-increment-store inside one handler call is
 * atomic without an explicit transaction.
 */

const DEFAULT_DAILY_LIMIT = 200;
const DEFAULT_PER_MINUTE_LIMIT = 20;

interface Counters {
  /** UTC date string YYYY-MM-DD for the current day bucket. */
  dayKey: string;
  dayCount: number;
  /** Epoch-minute index for the current minute bucket. */
  minuteKey: number;
  minuteCount: number;
}

interface ConsumeDecision {
  allowed: boolean;
  reason?: "minute" | "day";
  retryAfterMs?: number;
}

function msUntilUtcMidnight(now: number): number {
  const d = new Date(now);
  const nextUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
  return nextUtc - now;
}

export class RateLimiter implements DurableObject {
  readonly #state: DurableObjectState;
  private readonly dailyLimit: number;
  private readonly perMinuteLimit: number;

  constructor(state: DurableObjectState, env: { RATE_DAILY?: string; RATE_PER_MINUTE?: string }) {
    this.#state = state;
    this.dailyLimit = Number(env.RATE_DAILY) > 0 ? Number(env.RATE_DAILY) : DEFAULT_DAILY_LIMIT;
    this.perMinuteLimit =
      Number(env.RATE_PER_MINUTE) > 0 ? Number(env.RATE_PER_MINUTE) : DEFAULT_PER_MINUTE_LIMIT;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/consume" && request.method === "POST") {
      let now = Date.now();
      try {
        const body = (await request.json()) as { now?: number };
        if (typeof body.now === "number" && Number.isFinite(body.now)) now = body.now;
      } catch {
        // fall back to server clock
      }
      const decision = await this.consume(now);
      return new Response(JSON.stringify(decision), {
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }

  private async consume(now: number): Promise<ConsumeDecision> {
    const storage = this.#state.storage;
    const dayKey = new Date(now).toISOString().slice(0, 10);
    const minuteKey = Math.floor(now / 60_000);

    let counters = (await storage.get<Counters>("counters")) ?? {
      dayKey: "",
      dayCount: 0,
      minuteKey: -1,
      minuteCount: 0,
    };

    if (counters.dayKey !== dayKey) {
      counters = { ...counters, dayKey, dayCount: 0 };
    }
    if (counters.minuteKey !== minuteKey) {
      counters = { ...counters, minuteKey, minuteCount: 0 };
    }

    if (counters.minuteCount >= this.perMinuteLimit) {
      // Seconds until the current UTC minute rolls over, plus a small buffer.
      const retryAfterMs = (60 - Math.floor(now / 1000) % 60) * 1000 + 500;
      return { allowed: false, reason: "minute", retryAfterMs };
    }
    if (counters.dayCount >= this.dailyLimit) {
      return { allowed: false, reason: "day", retryAfterMs: msUntilUtcMidnight(now) };
    }

    counters.minuteCount += 1;
    counters.dayCount += 1;
    await storage.put("counters", counters);
    return { allowed: true };
  }
}
