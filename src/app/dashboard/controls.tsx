"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";

function useAction() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<{ error?: string | null } | void>) {
    setBusy(true);
    setError(null);
    const r = await fn();
    setBusy(false);
    if (r && r.error) setError(r.error);
    else router.refresh();
  }
  return { error, busy, run };
}

export function SignOut() {
  const router = useRouter();
  return (
    <button onClick={async () => { await authClient.signOut(); router.push("/login"); router.refresh(); }}>
      Sign out
    </button>
  );
}

export function OrgSwitcher({ orgs, activeId }: { orgs: { id: string; name: string }[]; activeId: string | null }) {
  const { run, error } = useAction();
  if (orgs.length === 0) return <p className="muted">You are not in any organization yet.</p>;
  return (
    <div>
      <select
        value={activeId ?? ""}
        onChange={(e) => run(async () => { await authClient.organization.setActive({ organizationId: e.target.value }); })}
      >
        <option value="" disabled>Select organization</option>
        {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export function CreateOrg() {
  const { run, busy, error } = useAction();
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const name = String(new FormData(form).get("name")).trim();
        if (!name) return;
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + Math.random().toString(36).slice(2, 6);
        run(async () => {
          const r = await authClient.organization.create({ name, slug });
          if (r.error) return { error: r.error.message ?? "Could not create organization" };
          form.reset();
        });
      }}
    >
      <input name="name" placeholder="New organization name" required maxLength={60} />
      <button disabled={busy}>Create</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

async function api(path: string, init: RequestInit): Promise<{ error?: string | null }> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" } });
  if (res.ok) return {};
  const body = await res.json().catch(() => ({}));
  return { error: body.error ?? `Request failed (${res.status})` };
}

export function NewProject() {
  const { run, busy, error } = useAction();
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const name = String(new FormData(form).get("name"));
        run(async () => {
          const r = await api("/api/projects", { method: "POST", body: JSON.stringify({ name }) });
          if (!r.error) form.reset();
          return r;
        });
      }}
    >
      <input name="name" placeholder="Project name" required maxLength={100} />
      <button className="primary" disabled={busy}>Add project</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

export function ProjectRow({ id }: { id: string }) {
  const { run, busy, error } = useAction();
  return (
    <>
      <button className="danger" disabled={busy} onClick={() => run(() => api(`/api/projects/${id}`, { method: "DELETE" }))}>
        Delete
      </button>
      {error && <span className="error">{error}</span>}
    </>
  );
}

export function InviteForm({ orgId }: { orgId: string }) {
  const { run, busy, error } = useAction();
  const [sent, setSent] = useState(false);
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        run(async () => {
          const r = await authClient.organization.inviteMember({
            email: String(f.get("email")),
            role: f.get("role") as "member" | "admin",
            organizationId: orgId,
          });
          if (r.error) return { error: r.error.message ?? "Could not invite" };
          form.reset();
          setSent(true);
        });
      }}
    >
      <input name="email" type="email" placeholder="teammate@example.com" required />
      <select name="role" defaultValue="member">
        <option value="member">member</option>
        <option value="admin">admin</option>
      </select>
      <button disabled={busy}>Invite</button>
      {sent && <span className="muted">Invitation created.</span>}
      {error && <p className="error">{error}</p>}
    </form>
  );
}
