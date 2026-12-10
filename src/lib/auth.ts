import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import type { SecondaryStorage } from "@better-auth/core/db";
import { env } from "./env";
import { pool } from "./db";
import { redis } from "./redis";
import { logger } from "./logger";

// Better Auth wants a few atomic primitives from Redis so rate limits and one-time
// values work correctly when several app instances run at once.
const INCR_WITH_TTL = `
  local v = redis.call('INCR', KEYS[1])
  if v == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return v`;

const secondaryStorage: SecondaryStorage = {
  get: (key) => redis.get(key),
  set: async (key, value, ttl) => {
    if (ttl) await redis.set(key, value, "EX", ttl);
    else await redis.set(key, value);
  },
  delete: async (key) => {
    await redis.del(key);
  },
  getAndDelete: (key) => redis.getdel(key),
  increment: async (key, ttl) => Number(await redis.eval(INCR_WITH_TTL, 1, key, ttl)),
};

export const auth = betterAuth({
  baseURL: env.APP_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: pool, // same pool as our own queries (connects as app_user)

  // Sessions live in Redis (fast lookups, shared by all instances) AND in Postgres
  // (so a Redis flush does not log everybody out).
  secondaryStorage,
  session: {
    storeSessionInDatabase: true,
    expiresIn: 60 * 60 * 24 * 7, // absolute lifetime: 7 days
    updateAge: 60 * 60 * 24, // sliding refresh: at most once a day
    // cookieCache is OFF on purpose: with it on, a revoked session keeps working
    // until the cached cookie expires. Off = revocation is instant.
  },

  emailAndPassword: {
    enabled: true, // passwords are hashed with scrypt by default
    minPasswordLength: 12,
    maxPasswordLength: 128,
    // Turn this on in production once you configure sendVerificationEmail (see README).
    requireEmailVerification: false,
  },

  socialProviders:
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {},

  // Origin allowlist. Better Auth rejects cross-origin state-changing requests to /api/auth/*.
  trustedOrigins: [env.APP_URL],

  // Rate limits for /api/auth/* only. Our own routes use src/lib/rate-limit.ts.
  rateLimit: {
    enabled: true, // by default it is only on in production, we want it everywhere
    storage: "secondary-storage", // Redis, so the limit is shared across instances
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 3 },
      "/forget-password": { window: 300, max: 3 },
    },
  },

  advanced: {
    // Client IP comes from this header. It is only safe because the reverse proxy
    // (Caddy) overwrites it. See README, "Trusting proxy headers".
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    useSecureCookies: env.APP_URL.startsWith("https://"),
  },

  databaseHooks: {
    session: {
      create: {
        after: async (session) => {
          logger.info({ userId: session.userId, event: "login" }, "session created");
        },
      },
    },
  },

  // The organization plugin IS the multi-tenancy model: organizations, members, roles,
  // invitations, and "active organization" stored on the session.
  // nextCookies must stay LAST in the plugins array.
  plugins: [organization({
      allowUserToCreateOrganization: true,
      invitationExpiresIn: 60 * 60 * 48, // invitation links die after 48h
      // No mail provider is wired up. In dev the invite link is printed in the server log.
      // In production, replace this body with a call to Resend, Postmark, SES, etc.
      sendInvitationEmail: async ({ id, email, organization: org }) => {
        logger.info(
          { to: email, org: org.name, link: `${env.APP_URL}/accept-invitation/${id}` },
          "INVITATION (dev: open this link as the invited user)",
        );
      },
    }), nextCookies()],
});
