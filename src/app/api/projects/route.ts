import { z } from "zod";
import { route } from "@/lib/http";
import { requireTenant, withTenant } from "@/lib/tenant";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// .strict() rejects unknown keys. That stops mass assignment: a client cannot sneak in
// org_id or owner_id, those always come from the verified session.
const CreateProject = z.object({ name: z.string().trim().min(1).max(100) }).strict();

export const GET = route(async () => {
  const ctx = await requireTenant();
  const rows = await withTenant(ctx, async (c) => {
    // No WHERE org_id = ... here on purpose. RLS adds it. That is the point.
    const r = await c.query(`SELECT id, name, owner_id, created_at FROM projects ORDER BY created_at DESC LIMIT 100`);
    return r.rows;
  });
  return Response.json({ projects: rows });
});

export const POST = route(async (req) => {
  const ctx = await requireTenant();
  await enforceRateLimit("projects:create", ctx.userId, { points: 20, duration: 60 });

  const input = CreateProject.parse(await req.json().catch(() => ({})));

  const project = await withTenant(ctx, async (c) => {
    const r = await c.query(
      `INSERT INTO projects (org_id, owner_id, name) VALUES ($1, $2, $3) RETURNING id, name, created_at`,
      [ctx.orgId, ctx.userId, input.name],
    );
    await c.query(`INSERT INTO audit_log (org_id, actor_id, action, target_id) VALUES ($1, $2, 'project.create', $3)`, [
      ctx.orgId,
      ctx.userId,
      r.rows[0].id,
    ]);
    return r.rows[0];
  });
  return Response.json({ project }, { status: 201 });
});
