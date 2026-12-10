import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { withTenant } from "../src/lib/with-tenant";
import { pool } from "../src/lib/db";

// `admin` connects as migrator (the table owner) ONLY to create fixtures.
// Everything we are actually testing goes through `pool` / withTenant, i.e. as app_user.
const admin = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });

const ids = { alice: "t_alice", bob: "t_bob", carol: "t_carol", orgA: "t_orgA", orgB: "t_orgB" };
const A = { userId: ids.alice, orgId: ids.orgA, role: "member" };
const A_ADMIN = { userId: ids.carol, orgId: ids.orgA, role: "admin" };
const B = { userId: ids.bob, orgId: ids.orgB, role: "member" };

beforeAll(async () => {
  await cleanup();
  for (const u of [ids.alice, ids.bob, ids.carol]) {
    await admin.query(
      `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $1, $1 || '@test.dev', true)`,
      [u],
    );
  }
  for (const o of [ids.orgA, ids.orgB]) {
    await admin.query(`INSERT INTO organization (id, name, slug, "createdAt") VALUES ($1, $1, $1, now())`, [o]);
  }
});

afterAll(async () => {
  await cleanup();
  await admin.end();
  await pool.end();
});

async function cleanup() {
  await admin.query(`DELETE FROM organization WHERE id LIKE 't\\_%'`); // cascades to projects and audit_log
  await admin.query(`DELETE FROM "user" WHERE id LIKE 't\\_%'`);
}

const addProject = (ctx: typeof A, name: string, orgId = ctx.orgId, ownerId = ctx.userId) =>
  withTenant(ctx, (c) =>
    c.query(`INSERT INTO projects (org_id, owner_id, name) VALUES ($1, $2, $3) RETURNING id`, [orgId, ownerId, name]),
  );

describe("Row Level Security on projects", () => {
  it("a tenant only sees its own rows", async () => {
    await addProject(A, "A-secret");
    await addProject(B, "B-secret");
    const a = await withTenant(A, (c) => c.query(`SELECT name FROM projects`));
    const b = await withTenant(B, (c) => c.query(`SELECT name FROM projects`));
    expect(a.rows.map((r) => r.name)).toEqual(["A-secret"]);
    expect(b.rows.map((r) => r.name)).toEqual(["B-secret"]);
  });

  it("an explicit WHERE for another org still returns nothing", async () => {
    const r = await withTenant(A, (c) => c.query(`SELECT * FROM projects WHERE org_id = $1`, [ids.orgB]));
    expect(r.rowCount).toBe(0);
  });

  it("no context set means zero rows (fail closed)", async () => {
    const r = await pool.query(`SELECT * FROM projects`);
    expect(r.rowCount).toBe(0);
  });

  it("cannot insert a row into another org (WITH CHECK)", async () => {
    await expect(addProject(A, "evil", ids.orgB)).rejects.toThrow(/row-level security/);
  });

  it("cannot insert a row owned by someone else", async () => {
    await expect(addProject(A, "evil", ids.orgA, ids.bob)).rejects.toThrow(/row-level security/);
  });

  it("cannot move a row to another org with UPDATE", async () => {
    await expect(
      withTenant(A, (c) => c.query(`UPDATE projects SET org_id = $1`, [ids.orgB])),
    ).rejects.toThrow(/row-level security/);
  });

  it("delete: a plain member cannot delete someone else's project, an admin can", async () => {
    await addProject(A, "alice-only"); // owned by alice
    const member = await withTenant({ ...A, userId: ids.bob }, (c) =>
      c.query(`DELETE FROM projects WHERE name = 'alice-only'`),
    );
    expect(member.rowCount).toBe(0);
    const admin_ = await withTenant(A_ADMIN, (c) => c.query(`DELETE FROM projects WHERE name = 'alice-only'`));
    expect(admin_.rowCount).toBe(1);
  });
});

describe("context handling", () => {
  it("transaction-local settings are wiped on COMMIT (no leak through the pool)", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_org_id', 'leak-me', true)`);
      await c.query("COMMIT");
      const r = await c.query(`SELECT app_org_id() AS org`);
      expect(r.rows[0].org).toBeNull();
    } finally {
      c.release();
    }
  });

  it("withTenant rolls back when the callback throws", async () => {
    await expect(
      withTenant(A, async (c) => {
        await c.query(`INSERT INTO projects (org_id, owner_id, name) VALUES ($1, $2, 'ghost')`, [A.orgId, A.userId]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const r = await withTenant(A, (c) => c.query(`SELECT 1 FROM projects WHERE name = 'ghost'`));
    expect(r.rowCount).toBe(0);
  });
});

describe("database configuration guards", () => {
  it("app_user cannot bypass RLS", async () => {
    const r = await pool.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("every tenant table has RLS enabled AND forced", async () => {
    const r = await admin.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('projects', 'audit_log')`,
    );
    expect(r.rowCount).toBe(2);
    for (const row of r.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it("FORCE works: even the table owner sees nothing without context", async () => {
    const r = await admin.query(`SELECT count(*)::int AS n FROM projects`);
    expect(r.rows[0].n).toBe(0);
  });
});

describe("audit_log is append only", () => {
  it("insert works, update and delete affect nothing", async () => {
    await withTenant(A, (c) =>
      c.query(`INSERT INTO audit_log (org_id, actor_id, action) VALUES ($1, $2, 'test')`, [A.orgId, A.userId]),
    );
    const upd = await withTenant(A, (c) => c.query(`UPDATE audit_log SET action = 'tampered'`));
    const del = await withTenant(A, (c) => c.query(`DELETE FROM audit_log`));
    expect(upd.rowCount).toBe(0);
    expect(del.rowCount).toBe(0);
    const rows = await withTenant(A, (c) => c.query(`SELECT action FROM audit_log`));
    expect(rows.rows[0].action).toBe("test");
  });

  it("cannot write an audit entry for someone else", async () => {
    await expect(
      withTenant(A, (c) =>
        c.query(`INSERT INTO audit_log (org_id, actor_id, action) VALUES ($1, $2, 'x')`, [A.orgId, ids.bob]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
