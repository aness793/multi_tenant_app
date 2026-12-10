import { z } from "zod";
import { route, HttpError } from "@/lib/http";
import { requireTenant, withTenant } from "@/lib/tenant";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export const DELETE = route(async (_req, { params }: { params: Promise<{ id: string }> }) => {
  const ctx = await requireTenant();
  await enforceRateLimit("projects:delete", ctx.userId, { points: 30, duration: 60 });
  const { id } = z.object({ id: z.string().uuid() }).parse(await params);

  await withTenant(ctx, async (c) => {
    const r = await c.query(`DELETE FROM projects WHERE id = $1`, [id]);
    // 0 rows = it does not exist, it belongs to another org, OR the delete policy refused us.
    // We deliberately answer the same 404 for all three so nobody can probe which ids exist.
    if (r.rowCount === 0) throw new HttpError(404, "Not found");
    await c.query(`INSERT INTO audit_log (org_id, actor_id, action, target_id) VALUES ($1, $2, 'project.delete', $3)`, [
      ctx.orgId,
      ctx.userId,
      id,
    ]);
  });
  return Response.json({ ok: true });
});
