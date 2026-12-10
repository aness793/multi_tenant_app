import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// Validated once at startup. If anything is missing or malformed the process crashes
// immediately, instead of failing at 3am on the first request that needs the value.
export const env = createEnv({
  server: {
    // Connects as app_user (RLS enforced). NEVER put the migrator URL here.
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    // The public URL of the app, also the single allowed Origin for state-changing requests.
    APP_URL: z.string().url(),
    // Optional Google sign-in. Both or neither.
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  },
  client: {},
  // Every variable must be listed here (Next.js inlines env access at build time).
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    APP_URL: process.env.APP_URL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    LOG_LEVEL: process.env.LOG_LEVEL,
  },
  skipValidation: process.env.SKIP_ENV_VALIDATION === "1", // only for `next build` in Docker
});
