// End-to-end tests against a RUNNING app (npm run build && npm start, or docker compose up).
//   E2E_BASE_URL=http://localhost:3000 npm test
// They go through real HTTP, so they exercise proxy.ts, Better Auth, rate limits, cookies and RLS together.
import { describe, expect, it } from "vitest";

const BASE = process.env.E2E_BASE_URL;
const ORIGIN = process.env.APP_URL ?? "http://localhost:3000";

/** A tiny browser: keeps cookies, always sends a same-origin Origin header, fakes a client IP. */
function browser(ip = `10.${rnd(255)}.${rnd(255)}.${rnd(255)}`) {
  const jar = new Map<string, string>();
  async function call(path: string, init: RequestInit & { origin?: string | null } = {}) {
    const headers = new Headers(init.headers);
    headers.set("x-forwarded-for", ip);
    if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
    if (init.body) headers.set("content-type", "application/json");
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetch(BASE + path, { ...init, headers, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i), value = pair.slice(i + 1);
      if (value === "" || /max-age=0/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  }
  const json = (path: string, method: string, body?: unknown, extra: RequestInit & { origin?: string | null } = {}) =>
    call(path, { method, body: body === undefined ? undefined : JSON.stringify(body), ...extra });
  return { call, json, jar };
}
function rnd(n: number) { return Math.floor(Math.random() * n); }
const uniq = () => Math.random().toString(36).slice(2, 10);

async function signUp(b: ReturnType<typeof browser>, label: string) {
  const email = `${label}-${uniq()}@e2e.test`;
  const res = await b.json("/api/auth/sign-up/email", "POST", { email, password: "correct-horse-battery", name: label });
  expect(res.status).toBe(200);
  return email;
}
async function newOrg(b: ReturnType<typeof browser>, name: string) {
  const res = await b.json("/api/auth/organization/create", "POST", { name, slug: `${name}-${uniq()}` });
  expect(res.status).toBe(200);
  return (await res.json()).id as string;
}

describe.skipIf(!BASE)("end to end", () => {
  it("serves a nonce based CSP, request id, and hides the framework header", async () => {
    const res = await fetch(BASE + "/login");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(res.headers.get("x-powered-by")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    // the nonce in the header is the one stamped on Next's inline scripts
    const nonce = csp.match(/'nonce-([^']+)'/)![1];
    expect(await res.text()).toContain(`nonce="${nonce}"`);
  });

  it("health endpoints", async () => {
    expect((await fetch(BASE + "/healthz")).status).toBe(200);
    const ready = await fetch(BASE + "/readyz");
    expect(await ready.json()).toMatchObject({ ok: true, checks: { postgres: true, redis: true } });
  });

  it("rejects unauthenticated API calls", async () => {
    const b = browser();
    expect((await b.json("/api/projects", "GET")).status).toBe(401);
  });

  it("session cookie is HttpOnly and SameSite=Lax", async () => {
    const b = browser();
    const res = await b.json("/api/auth/sign-up/email", "POST", {
      email: `cookie-${uniq()}@e2e.test`, password: "correct-horse-battery", name: "c",
    });
    const cookie = res.headers.getSetCookie().find((c) => c.includes("session_token"))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("tenant isolation over HTTP, ownership rules, and instant revocation", async () => {
    const alice = browser(), bob = browser(), carol = browser();
    const aliceEmail = await signUp(alice, "alice");
    await signUp(bob, "bob");
    const carolEmail = await signUp(carol, "carol");
    const orgA = await newOrg(alice, "acme");
    await newOrg(bob, "globex");

    const created = await alice.json("/api/projects", "POST", { name: "acme-roadmap" });
    expect(created.status).toBe(201);
    const projectId = (await created.json()).project.id as string;
    await bob.json("/api/projects", "POST", { name: "globex-secret" });

    // each tenant sees only its own project
    const a = (await (await alice.json("/api/projects", "GET")).json()).projects.map((p: any) => p.name);
    const bb = (await (await bob.json("/api/projects", "GET")).json()).projects.map((p: any) => p.name);
    expect(a).toEqual(["acme-roadmap"]);
    expect(bb).toEqual(["globex-secret"]);

    // bob cannot delete alice's project, even knowing its id (same 404 as "does not exist")
    expect((await bob.json(`/api/projects/${projectId}`, "DELETE")).status).toBe(404);

    // client supplied org_id / owner_id is rejected (strict schema), not trusted
    const forged = await bob.json("/api/projects", "POST", { name: "x", org_id: orgA });
    expect(forged.status).toBe(400);

    // invite carol as plain member of acme: she sees acme data but cannot delete alice's project
    const inv = await alice.json("/api/auth/organization/invite-member", "POST", {
      email: carolEmail, role: "member", organizationId: orgA,
    });
    expect(inv.status).toBe(200);
    const invitationId = (await inv.json()).id as string;
    expect((await carol.json("/api/auth/organization/accept-invitation", "POST", { invitationId })).status).toBe(200);
    expect((await carol.json("/api/auth/organization/set-active", "POST", { organizationId: orgA })).status).toBe(200);
    const carolView = (await (await carol.json("/api/projects", "GET")).json()).projects.map((p: any) => p.name);
    expect(carolView).toEqual(["acme-roadmap"]);
    expect((await carol.json(`/api/projects/${projectId}`, "DELETE")).status).toBe(404);

    // sign out revokes the session immediately
    const stale = new Map(alice.jar);
    await alice.json("/api/auth/sign-out", "POST", {});
    const replay = browser();
    for (const [k, v] of stale) replay.jar.set(k, v);
    expect((await replay.json("/api/projects", "GET")).status).toBe(401);
    expect(aliceEmail).toBeTruthy();
  });

  it("blocks cross-origin and origin-less state changing requests (CSRF)", async () => {
    const b = browser();
    await signUp(b, "csrf");
    await newOrg(b, "csrf-org");
    expect((await b.json("/api/projects", "POST", { name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.json("/api/projects", "POST", { name: "x" }, { origin: null })).status).toBe(403);
    expect((await b.json("/api/projects", "POST", { name: "x" })).status).toBe(201);
  });

  it("rate limits login attempts per IP (Redis backed)", async () => {
    const b = browser("203.0.113." + rnd(250));
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await b.json("/api/auth/sign-in/email", "POST", { email: "nobody@e2e.test", password: "wrong-password-123" });
      statuses.push(r.status);
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
    expect(statuses[0]).not.toBe(429);
  });

  it("rate limits our own API routes with Retry-After", async () => {
    const b = browser();
    await signUp(b, "rl");
    await newOrg(b, "rl-org");
    let last = 0, retry: string | null = null;
    for (let i = 0; i < 22; i++) {
      const r = await b.json("/api/projects", "POST", { name: `p${i}` });
      last = r.status;
      if (r.status === 429) { retry = r.headers.get("retry-after"); break; }
    }
    expect(last).toBe(429);
    expect(Number(retry)).toBeGreaterThan(0);
  });
});
