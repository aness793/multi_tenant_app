import { RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible";
import { redis } from "./redis";
import { HttpError } from "./http";
import { logger } from "./logger";

const limiters = new Map<string, RateLimiterRedis>();

/**
 * Counts one hit against `key`. Throws HttpError(429) with a Retry-After header when over the limit.
 * Counters live in Redis, so the limit is shared by every app instance.
 *
 * `name` + `key` => e.g. ("projects:create", userId). Choose the key carefully:
 * per user for authenticated routes, per IP (and per account) for anonymous ones.
 *
 * If Redis is down we log and ALLOW the request (fail open) so a Redis outage does not take
 * the whole app down. Flip to fail closed (throw 503) for routes where abuse is worse than downtime.
 */
export async function enforceRateLimit(name: string, key: string, opts: { points: number; duration: number }) {
  let limiter = limiters.get(name);
  if (!limiter) {
    limiter = new RateLimiterRedis({
      storeClient: redis,
      keyPrefix: `rl:${name}`,
      points: opts.points,
      duration: opts.duration,
    });
    limiters.set(name, limiter);
  }
  try {
    await limiter.consume(key);
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      const retry = Math.max(1, Math.ceil(err.msBeforeNext / 1000));
      throw new HttpError(429, "Too many requests", { "Retry-After": String(retry) });
    }
    logger.error({ err, name }, "rate limiter unavailable, failing open");
  }
}
