import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { requireTenant, withTenant } from "@/lib/tenant";
import { HttpError } from "@/lib/http";
import { CreateOrg, InviteForm, NewProject, OrgSwitcher, ProjectRow, SignOut } from "./controls";

export default async function Dashboard() {
  const h = await headers();
  const session = await auth.api.getSession({ headers: h });
  if (!session) redirect("/login");

  const orgs = await auth.api.listOrganizations({ headers: h });
  const activeId = session.session.activeOrganizationId ?? null;

  // requireTenant re-verifies membership. If it fails, we just show "no active organization".
  let ctx: Awaited<ReturnType<typeof requireTenant>> | null = null;
  try {
    ctx = await requireTenant();
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
  }

  const projects = ctx
    ? await withTenant(ctx, async (c) => {
        const r = await c.query<{ id: string; name: string; owner_id: string }>(
          `SELECT id, name, owner_id FROM projects ORDER BY created_at DESC LIMIT 100`,
        );
        return r.rows;
      })
    : [];

  const canManage = ctx?.role === "owner" || ctx?.role === "admin";

  return (
    <>
      <div className="row between">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">{session.user.email}{ctx && <> · role <span className="badge">{ctx.role}</span></>}</p>
        </div>
        <SignOut />
      </div>

      <div className="card">
        <h2>Organization</h2>
        <OrgSwitcher orgs={orgs.map((o) => ({ id: o.id, name: o.name }))} activeId={activeId} />
        <CreateOrg />
      </div>

      {ctx ? (
        <>
          <div className="card">
            <h2>Projects (isolated by Row Level Security)</h2>
            <NewProject />
            <ul>
              {projects.length === 0 && <li className="muted">No projects yet.</li>}
              {projects.map((p) => (
                <li key={p.id}>
                  <span>{p.name}</span>
                  <span className="row">
                    {p.owner_id === ctx.userId && <span className="badge">yours</span>}
                    {(p.owner_id === ctx.userId || canManage) && <ProjectRow id={p.id} />}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {canManage && (
            <div className="card">
              <h2>Invite a member</h2>
              <InviteForm orgId={ctx.orgId} />
              <p className="muted">No mail server is configured: the invite link is printed in the server log.</p>
            </div>
          )}
        </>
      ) : (
        <p className="muted">Create or select an organization to continue.</p>
      )}
    </>
  );
}
