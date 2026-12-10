import Redis from "ioredis";
import { env } from "./env";
import { logger } from "./logger";

const g = globalThis as unknown as { __redis?: Redis };

export const redis =
  g.__redis ??
  new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false, // fail fast when Redis is down instead of hanging requests
  });

redis.on("error", (err) => logger.warn({ err: err.message }, "redis error"));

if (process.env.NODE_ENV !== "production") g.__redis = redis;
