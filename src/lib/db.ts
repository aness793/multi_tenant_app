import { Pool } from "pg";
import { env } from "./env";

// ONE pool for the whole process, shared by Better Auth and by our own queries.
// In dev, Next hot-reloads modules, so we stash the pool on globalThis to avoid
// opening a new pool on every edit and exhausting Postgres connections.
const g = globalThis as unknown as { __pool?: Pool };

export const pool =
  g.__pool ??
  new Pool({
    connectionString: env.DATABASE_URL,
    max: 10, // per app instance. instances * max must stay below Postgres max_connections
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

if (process.env.NODE_ENV !== "production") g.__pool = pool;
