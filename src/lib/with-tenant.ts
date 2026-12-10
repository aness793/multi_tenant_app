import type { PoolClient } from "pg";
import { pool } from "./db";

/**
 * Runs `fn` inside ONE transaction on ONE connection, with the tenant context set
 * as transaction-local settings. Row Level Security policies read these settings.
 *
 * - `true` as the 3rd arg of set_config = local to this transaction. When COMMIT or
 *   ROLLBACK runs, Postgres resets them, so a pooled connection never leaks context
 *   from one request to the next.
 * - Both values are passed as parameters ($1, $2), never concatenated into SQL.
 */
export async function withTenant<T>(
  ctx: { userId: string; orgId: string; role: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_org_id',  $2, true),
              set_config('app.current_role',    $3, true)`,
      [ctx.userId, ctx.orgId, ctx.role],
    );
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
