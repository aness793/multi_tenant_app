import { headers } from "next/headers";
import { auth } from "./auth";
import { pool } from "./db";
import { withTenant } from "./with-tenant";
import { HttpError } from "./http";

export type TenantContext = { userId: string; orgId: string; role: string };

/**
 * Turns "a request with a session cookie" into a VERIFIED tenant context.
 * The org id never comes from the client (body, query, header). It comes from the session,
 * and we re-check membership in the database on every request, so removing someone
 * from an org takes effect immediately even if their session still points at it.
 */
export async function requireTenant(): Promise<TenantContext> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new HttpError(401, "Not signed in");

  const orgId = session.session.activeOrganizationId;
  if (!orgId) throw new HttpError(400, "No active organization");

  // member table is not under RLS (it is auth infrastructure), so a plain query works.
  const { rows } = await pool.query<{ role: string }>(
    `SELECT role FROM member WHERE "userId" = $1 AND "organizationId" = $2`,
    [session.user.id, orgId],
  );
  if (rows.length === 0) throw new HttpError(403, "Not a member of this organization");

  return { userId: session.user.id, orgId, role: rows[0].role };
}

export { withTenant };
