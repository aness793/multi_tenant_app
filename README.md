# Multi-tenant starter (Next.js, Postgres RLS, Better Auth)

A small but production-shaped multi-tenant app. Its job is to be **read, understood, then rebuilt by you**.
Every file has comments explaining the "why". This README explains how the pieces fit together.

- [1. What you get](#1-what-you-get)
- [2. Run it](#2-run-it)
- [3. Multi-tenancy in five minutes](#3-multi-tenancy-in-five-minutes)
- [4. Architecture and the life of one request](#4-architecture-and-the-life-of-one-request)
- [5. File map](#5-file-map)
- [6. Each concept, as implemented here](#6-each-concept-as-implemented-here)
- [7. Tests: what each one proves](#7-tests-what-each-one-proves)
- [8. Deploying](#8-deploying)
- [9. What is NOT included, and what I did not verify](#9-what-is-not-included-and-what-i-did-not-verify)
- [10. How to rebuild this yourself](#10-how-to-rebuild-this-yourself)
- [11. Troubleshooting](#11-troubleshooting)

---

## 1. What you get

| Area | Implementation | Where |
| --- | --- | --- |
| Tenancy model | Shared database, `org_id` on every tenant table, **Row Level Security** | `migrations/*_tenant-tables.sql`, `src/lib/with-tenant.ts` |
| Auth | Better Auth: email + password (scrypt), optional Google (OIDC), DB + Redis sessions | `src/lib/auth.ts` |
| Orgs / roles | Better Auth `organization` plugin: orgs, members, `owner`/`admin`/`member`, invitations | `src/lib/auth.ts` |
| CSRF | SameSite=Lax cookies + Origin check on every state-changing API call | `src/proxy.ts` |
| CSP | Per-request nonce, `strict-dynamic`, no `unsafe-inline` for scripts in production | `src/proxy.ts` |
| Rate limiting | Auth endpoints (built in) + our own routes (`rate-limiter-flexible`), both in Redis | `src/lib/auth.ts`, `src/lib/rate-limit.ts` |
| Validation | Zod, strict schemas on request bodies and route params, Zod on env vars | `src/app/api/projects/**`, `src/lib/env.ts` |
| Postgres | Separate owner and app roles, composite indexes, migrations as plain SQL | `docker/init/`, `migrations/` |
| Observability | pino JSON logs with secret redaction, request ids, audit log table, `/healthz`, `/readyz` | `src/lib/logger.ts`, `src/lib/http.ts` |
| Tests | RLS integration tests against real Postgres, end-to-end tests over HTTP | `tests/` |
| Delivery | Dockerfile, dev compose, prod compose + Caddy, GitHub Actions CI | repo root |

Versions this was built and tested with: Next.js 16.5, React 19, Better Auth 1.7.29 (pinned exactly),
TypeScript 5.9, Zod 4, Node 22.

---

## 2. Run it

Requirements: Node 22+, Docker.

```bash
npm install
cp .env.example .env
docker compose up -d          # Postgres 17 + Redis. Creates the migrator and app_user roles on first start.
npm run db:migrate            # creates auth tables, then tenant tables + RLS policies
npm run dev                   # http://localhost:3000
```

Then in the browser:

1. Sign up (password of at least 12 characters), create an organization, add a project.
2. Open a private window, sign up as a second user, create a different org. You will not see the first org's projects.
3. As the first user, invite the second user's email. There is no mail server, so **the invite link is printed in the terminal running `npm run dev`**. Open it as the second user.

Run the tests:

```bash
npm test                      # RLS tests (need docker compose up + db:migrate)
npm run build && npm start    # in one terminal
npm run test:e2e              # in another: full HTTP tests
```

---

## 3. Multi-tenancy in five minutes

A **tenant** is one customer organization using your app. Everyone shares one codebase. The question is how you keep
tenant A from ever seeing tenant B's data. There are three common models:

| Model | How | Good | Bad |
| --- | --- | --- | --- |
| Database per tenant | Separate DB for each customer | Strongest isolation, easy per-tenant backup/restore | Expensive, migrations run N times, hard past a few hundred tenants |
| Schema per tenant | One DB, one Postgres schema per customer | Good isolation | Migrations run N times, catalog bloat, awkward with pools |
| **Shared tables + `org_id`** (this repo) | Every row carries the tenant id | Cheap, simple migrations, scales to many small tenants | A single missing `WHERE` leaks data. This is why we add RLS |

With shared tables, the classic bug is a forgotten `WHERE org_id = ?` in one query. **Row Level Security moves that rule
from "every developer remembers it" to "the database enforces it"**. Even a buggy query, or an AI-generated one, cannot
return another tenant's rows, because Postgres appends the policy to every query on that table.

Three ideas carry the whole design:

1. **Identity**: who is this user, and which org are they acting in? Comes from the session (Better Auth).
2. **Context**: before running queries, we tell Postgres "user X, org Y, role Z" using transaction-local settings.
3. **Enforcement**: RLS policies compare each row's `org_id` to that context.

If any of the three is wrong, you leak. The tests in section 7 attack each one.

---

## 4. Architecture and the life of one request

```
Browser
  │  HTTPS
  ▼
Caddy (prod)         terminates TLS, sets X-Forwarded-For, adds HSTS, load balances
  │
  ▼
Next.js app (x2)     src/proxy.ts  ->  route handler  ->  Postgres (as app_user)
  │                                                  └->  Redis (sessions, rate limits)
  ▼
Postgres             RLS policies enforce tenant isolation
```

### What happens on `POST /api/projects {"name":"Roadmap"}`

1. **`src/proxy.ts`** runs first.
   - Generates a request id.
   - Because the method is POST and the path is `/api/...`, it checks that the `Origin` header equals `APP_URL`.
     A request from `https://evil.example` gets `403` here and goes no further. (CSRF defense, layer 2.)
   - Generates a CSP nonce and sets the `Content-Security-Policy` header.
2. **`route()` in `src/lib/http.ts`** wraps the handler: attaches a request id to all logs, converts errors into clean JSON.
3. **`requireTenant()` in `src/lib/tenant.ts`**
   - Reads the session cookie through Better Auth (Redis lookup, falls back to Postgres).
   - Takes `activeOrganizationId` from the **session**, never from the request.
   - Queries the `member` table to confirm the user still belongs to that org, and reads their role.
   - No session: `401`. No active org: `400`. Not a member: `403`.
4. **`enforceRateLimit()`** counts the hit in Redis: 20 project creations per user per minute. Over the limit: `429` + `Retry-After`.
5. **Zod** parses the body. `.strict()` means an extra key like `org_id` is rejected with `400` instead of ignored.
6. **`withTenant()`** in `src/lib/with-tenant.ts` takes a connection and runs, in one transaction:
   ```sql
   BEGIN;
   SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.current_role', $3, true);
   INSERT INTO projects (org_id, owner_id, name) VALUES (...);
   INSERT INTO audit_log (...);
   COMMIT;
   ```
7. **Postgres RLS** checks the `INSERT` against the `WITH CHECK` of `projects_insert`: the row's `org_id` must equal
   `app_org_id()` and `owner_id` must equal `app_user_id()`. If not, the statement fails.
8. `COMMIT` wipes the transaction-local settings, so the pooled connection is clean for the next request.

---

## 5. File map

```
docker/init/01-roles.sql        creates migrator + app_user (dev). Read this first.
docker/init-prod/01-roles.sh    same, passwords from env (prod)
migrations/
  *_better-auth.sql             auth tables, GENERATED by scripts/auth-schema.ts
  *_tenant-tables.sql           projects, audit_log, RLS functions and policies. The heart of the app.
scripts/auth-schema.ts          prints the SQL Better Auth needs (used after upgrades or new plugins)
src/proxy.ts                    request id, CSRF origin check, CSP nonce
src/lib/
  env.ts                        Zod-validated environment, crashes at boot if wrong
  db.ts                         the single pg Pool (connects as app_user)
  redis.ts                      the single Redis client
  auth.ts                       Better Auth config: sessions, orgs, rate limits, Redis storage
  auth-client.ts                browser-side Better Auth client
  tenant.ts                     requireTenant(): session -> verified {userId, orgId, role}
  with-tenant.ts                withTenant(): transaction + set_config for RLS
  http.ts                       HttpError + route() wrapper (errors, request ids, logging)
  rate-limit.ts                 enforceRateLimit() for our own routes
  logger.ts                     pino with redaction
src/app/
  api/auth/[...all]/route.ts    mounts every Better Auth endpoint
  api/projects/...              example tenant-scoped CRUD (create, list, delete)
  healthz, readyz               liveness and readiness
  login, dashboard, accept-invitation/[id]   the UI
tests/rls.test.ts               Postgres-level isolation tests
tests/e2e.test.ts               HTTP-level tests
Dockerfile, docker-compose*.yml, Caddyfile, .github/workflows/ci.yml
```

---

## 6. Each concept, as implemented here

### 6.1 Database roles: the most important setup step

`docker/init/01-roles.sql` creates two roles:

| Role | Used by | Powers |
| --- | --- | --- |
| `migrator` | the migration script only | owns the tables, can run DDL |
| `app_user` | the running app | `SELECT/INSERT/UPDATE/DELETE` only. `NOSUPERUSER NOBYPASSRLS` |

Why it matters: **superusers and roles with `BYPASSRLS` ignore every policy, and table owners ignore them too unless
you `FORCE` RLS.** If your app connects as `postgres` or as the table owner, RLS silently does nothing and your tests
pass while protecting nothing. Therefore:

- `DATABASE_URL` (the app) is `app_user`. `MIGRATION_DATABASE_URL` (migrations) is `migrator`. Never swap them.
- `ALTER DEFAULT PRIVILEGES ... FOR ROLE migrator` means every new table is automatically usable by `app_user`,
  so you never forget a `GRANT`.
- `tests/rls.test.ts` asserts `app_user` is not superuser and not `BYPASSRLS`.

### 6.2 Row Level Security

From `migrations/*_tenant-tables.sql`:

```sql
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE  ROW LEVEL SECURITY;
CREATE POLICY projects_select ON projects FOR SELECT USING (org_id = (SELECT app_org_id()));
```

- **ENABLE** turns policies on. **FORCE** applies them to the table owner as well. Do both on every tenant table.
- **No policy = no access.** With RLS on and no matching policy, a role sees zero rows. This is "fail closed".
- **`USING`** filters which existing rows you can see, update or delete. **`WITH CHECK`** validates the new row on
  `INSERT`/`UPDATE`. Without `WITH CHECK` on update, a user could move a row into another org by changing `org_id`.
- Policies are per command. `projects_delete` additionally requires being the owner of the row, or an org `owner`/`admin`.
  Policies for the same command combine with OR. To combine with AND, use `AS RESTRICTIVE`.
- `audit_log` has **no UPDATE or DELETE policy**, so it is append-only for the app.
- `(SELECT app_org_id())` instead of calling the function directly: Postgres then evaluates it **once per query**
  (an InitPlan) rather than once per row. Matters at scale.
- `NULLIF(current_setting(...), '')`: after a transaction that used `set_config(..., true)` ends, the setting can read
  as an empty string instead of NULL on that connection. Normalizing to NULL avoids surprises.
- **IDs are `text`, not `uuid`.** Better Auth generates string ids (not UUIDs), so `org_id` is `text` and there is no
  `::uuid` cast. Casting `''` to uuid would throw an error, another reason to normalize with `NULLIF`.

### 6.3 Passing context: `withTenant()`

`set_config(name, value, true)`: the `true` means **local to the current transaction**. At `COMMIT` or `ROLLBACK`
Postgres discards it. That is what makes it safe with connection pools, where one connection serves many users in turn.

Rules you must never break:

- Use `set_config(..., true)` or `SET LOCAL`. **Never plain `SET`** (it lasts for the whole connection and leaks to the next user).
- Always pass values as parameters (`$1`), never string-concatenate them into SQL.
- Do everything for the request on the **same client** inside the callback. Using `pool.query` inside would grab a
  different connection that has no context, and RLS would (correctly) return nothing.
- The org id comes from the verified session plus a membership check (`requireTenant`), **never** from the body,
  query string or a header. RLS enforces whatever org you tell it. If an attacker can choose it, RLS is useless.

### 6.4 Authentication: Better Auth

`src/lib/auth.ts` is about 100 lines of config. The library does the hard parts:

- **Passwords**: hashed with scrypt, 12 to 128 characters.
- **Sessions, not JWTs.** A random token in an `HttpOnly` cookie, looked up server side. Logging out or deleting the
  session takes effect immediately (the e2e test proves it). With stateless JWTs a revoked token stays valid until it
  expires, which forces you to build refresh rotation, theft detection and denylists. For a first-party web app,
  server-side sessions avoid all of that. You would use JWT/OAuth access tokens only if third parties or a mobile app
  need to call your API.
- **Redis + Postgres**: sessions live in Redis (fast, shared by all instances) and in Postgres (survive a Redis flush).
  The Redis adapter implements the atomic `increment` and `getAndDelete` operations Better Auth requires.
- **`cookieCache` is off.** Turning it on saves a Redis lookup but a revoked session would keep working until the cache expires.
- **Organizations**: the `organization` plugin creates `organization`, `member`, `invitation` tables and stores
  `activeOrganizationId` on the session. Roles are `owner`, `admin`, `member`.
- **Google sign-in** (OIDC): set `GOOGLE_CLIENT_ID/SECRET` and a button appears. The library runs the authorization
  code flow, validates state and ID token, and links the account. Redirect URI: `{APP_URL}/api/auth/callback/google`.
  (Not exercised by the tests because it needs real Google credentials.)
- Better Auth stores one-time values (verification tokens) in Redis when secondary storage is configured, so there is no `verification` table.

Gotcha: **server-side calls to `auth.api.*` bypass Better Auth's rate limiting.** The limiter only protects the HTTP endpoints.

### 6.5 CSRF, CORS and cookies

**CSRF** is: a malicious site makes your logged-in browser send a request to your app, and the browser attaches your cookie.
Defense in layers:

1. **`SameSite=Lax` cookies** (Better Auth default): the browser does not send the cookie on cross-site POSTs.
2. **Origin check** in `src/proxy.ts`: every state-changing `/api/*` request must carry `Origin: APP_URL`. Browsers always send `Origin`
   on cross-origin POSTs and on same-origin `fetch` POSTs. Requests with no Origin (curl, scripts) are rejected too, which is fine for a cookie-based web app.
3. **Never mutate on GET**: `Lax` cookies are still sent on top-level GET navigations, so a state-changing GET would be exploitable.
4. `/api/auth/*` is checked by Better Auth itself through `trustedOrigins`.

**CORS is not CSRF protection.** CORS only controls whether a browser lets another origin *read* a response. A
cross-site form POST still reaches your server. This app is same-origin, so it needs **no CORS headers at all**. If you
add CORS later: never reflect the request's `Origin` blindly, and never combine `*` with credentials.

**Same-origin vs same-site**: origin is scheme + host + port. Site is scheme + registrable domain, so `app.example.com` and `api.example.com`
are cross-origin but same-site. `SameSite` cookies work on site, CORS works on origin.

### 6.6 Content Security Policy

`src/proxy.ts` builds a new policy for every request with a random nonce:

```
script-src 'self' 'nonce-XYZ' 'strict-dynamic'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
```

Only scripts carrying that exact nonce run. An injected `<script>` has no nonce, so the browser blocks it. `strict-dynamic`
lets those trusted scripts load further scripts. Notes:

- Because the nonce changes per request, **pages must be rendered dynamically**. `src/app/layout.tsx` sets `dynamic = "force-dynamic"`.
  Static pre-rendering would bake in an old nonce and break the page.
- Development relaxes `unsafe-eval` and inline styles (React and hot reload need them). Production does not.
- No inline `style="..."` attributes anywhere: all styling is in `globals.css`. Adding one would be blocked by CSP.
- To adopt CSP on an existing app safely, start with the header `Content-Security-Policy-Report-Only`, fix what it reports, then enforce.
- Static headers (`nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) live in `next.config.ts`. HSTS is set by Caddy.

### 6.7 Rate limiting

Two layers, both stored in **Redis** so the count is shared across instances (an in-memory counter would give each
instance its own budget and be bypassable by load balancing):

- **Auth endpoints**: Better Auth's built-in limiter. Config in `auth.ts`: sign-in 5/min, sign-up 3/min, forgot-password 3/5min, per IP.
- **Our routes**: `enforceRateLimit(name, key, {points, duration})`. Create-project is 20/min per user. Returns `429` + `Retry-After`.

Choosing the key: per user for authenticated routes, per IP for anonymous ones. For login also consider per account
so one attacker cannot spread a password-guessing attack across many IPs.

**Trusting proxy headers.** The client IP comes from `X-Forwarded-For`. Any client can send that header. It is only safe
because Caddy overwrites it with the real client address (Caddy's default). If you deploy without such a proxy, or the
app is reachable directly, an attacker sets a random `X-Forwarded-For` per request and bypasses IP limits. Rule: the
app must only be reachable through your proxy.

If Redis is down, our limiter **fails open** (logs and allows) so an outage does not take the app down. Flip it to fail closed for routes where abuse is worse than downtime.

Limits of app-level rate limiting: it does not stop large DDoS (use Cloudflare or your host's network protection), and IP-based limits
punish many users behind one NAT.

### 6.8 Validation with Zod

Validate at every trust boundary: request bodies, route params, query strings, env vars.

- `.strict()` on request schemas rejects unknown keys. That prevents **mass assignment** (a client smuggling `org_id` or `role`).
- `z.string().uuid()` on the `:id` param, so garbage never reaches SQL.
- `src/lib/env.ts` validates env at boot. A missing variable crashes startup instead of failing on the first request.
- Zod checks that data is well-formed. It does not check that the user is **allowed** to do something (that is RLS and role checks),
  and it does not replace parameterized queries (every query here uses `$1` placeholders).

### 6.9 Postgres fundamentals

**Indexes.** Every query is filtered by org, so indexes start with `org_id`: `projects (org_id, created_at DESC)` serves
"list this org's newest projects" without a sort. Measure before adding more:

```sql
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM projects WHERE org_id = 'x' ORDER BY created_at DESC LIMIT 100;
```

Look for `Index Scan` (good) vs `Seq Scan` on big tables, actual rows vs estimated rows, and `Buffers` read counts.
Note that RLS adds its predicate to the plan, so run `EXPLAIN` inside a transaction with the context set, as `app_user`.

**Isolation levels.** The default, `READ COMMITTED`, is right for almost everything. Each statement sees the data committed at its start.
Use `SERIALIZABLE` when a rule spans several rows and concurrent requests could both pass the check, for example "at most 5 members per org":
two requests both count 4, both insert, you end at 6 (**write skew**). Under SERIALIZABLE Postgres aborts one of them with error `40001` and **you must retry**:

```ts
async function serializable<T>(ctx, fn: (c: PoolClient) => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await withTenant(ctx, async (c) => {
        await c.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"); // must be first statement after BEGIN
        return fn(c);
      });
    } catch (e: any) {
      if (e.code !== "40001" || i >= tries) throw e;
    }
  }
}
```

(The starter does not need it. It is here as the pattern for when you do.)

**Connection pooling.** `src/lib/db.ts` keeps one pool of 10 connections per app instance. Budget:
`instances x pool max` must stay below Postgres `max_connections`. If you outgrow that, add **PgBouncer in transaction mode**
(or use your provider's built-in pooler, as Neon and Supabase do). In transaction mode a client only owns a server connection
for the length of a transaction, which is exactly why `set_config(..., true)` is safe and plain `SET` is not. What transaction-mode pooling breaks:
plain `SET`, session-level advisory locks, `LISTEN/NOTIFY`, temp tables, `WITH HOLD` cursors, and prepared statements unless PgBouncer 1.21+ has `max_prepared_statements` set.
Run migrations on a **direct** connection, never through the pooler.

**Migrations** are plain SQL files run by `node-pg-migrate`, as `migrator`. Write them backward compatible (add a column, deploy,
backfill, then drop the old one in a later release) so old and new app versions can run side by side during a deploy.

### 6.10 Logging, observability, secrets

- **pino** logs JSON, one object per line, ready for any log shipper. `redact` removes cookies, authorization headers and
  password/token fields from every line even if someone logs a whole object by mistake.
- **Request id**: generated in `proxy.ts`, returned as `x-request-id`, attached to every log line from that request. When a user reports an error, ask for the id and grep.
- **Unhandled errors** are logged in full server side but the client only gets `{"error":"Internal error","requestId":...}`. Never leak stack traces or SQL errors.
- **`audit_log`** records who did what in which org (`project.create`, `project.delete`). It is append-only through RLS.
- **`/healthz`** (liveness) never touches dependencies, so a database blip does not make your orchestrator restart healthy containers.
  **`/readyz`** (readiness) checks Postgres and Redis. A load balancer should stop routing to an instance that returns `503`.
- **Secrets**: never commit `.env` (it is in `.gitignore`). Use a different value per environment. In production inject them from your platform's secret store
  or Docker secrets. CI runs **gitleaks** to catch committed secrets. `BETTER_AUTH_SECRET` signs cookies: rotating it logs everyone out.

### 6.11 Deployment overview

`Dockerfile` has stages: `deps` -> `migrate` (one-shot migration image) -> `build` -> `runner` (standalone Next server, non-root user, healthcheck).
CI (`.github/workflows/ci.yml`) runs typecheck, migrations, RLS tests, build, e2e tests against the built app, gitleaks and `npm audit`.
Details in the next section.

---

## 7. Tests: what each one proves

`tests/rls.test.ts` (talks to Postgres directly as `app_user`):

| Test | Proves |
| --- | --- |
| tenant only sees its own rows | basic isolation |
| explicit `WHERE org_id = other` returns nothing | RLS beats a malicious or buggy query |
| no context returns zero rows | fails closed |
| insert into another org / as another owner rejected | `WITH CHECK` on INSERT |
| UPDATE cannot move a row to another org | `WITH CHECK` on UPDATE |
| member cannot delete others' rows, admin can | role-aware policy |
| settings wiped on COMMIT | no leak through the pool |
| rollback on error | `withTenant` leaves nothing behind |
| `app_user` is not superuser / bypassrls | config guard |
| RLS enabled **and forced** on tenant tables, owner sees nothing | the `FORCE` footgun |
| audit_log update/delete do nothing | append-only |

I checked these tests can fail: I removed `FORCE` and a policy by hand and 5 of them went red, then restored them.

`tests/e2e.test.ts` (real HTTP against the built app): CSP header with a matching nonce on the page, no `X-Powered-By`, health endpoints,
`401` without a session, `HttpOnly` + `SameSite=Lax` cookie, two tenants isolated through the API, cross-tenant delete returns 404,
forged `org_id` in the body rejected, invited member sees the org but cannot delete others' projects, **session revoked immediately on sign-out**,
cross-origin and Origin-less POST rejected, login rate limit returns 429, API rate limit returns 429 with `Retry-After`.

Not covered by tests: Google login, browser rendering/hydration (no Playwright test), email flows.

---

## 8. Deploying

### Option A: managed (least operations)

App on Vercel/Fly/Railway, Postgres on Neon or Supabase, Redis on Upstash. You get TLS, a proxy and a pooler for free.
Things to do yourself:

1. Create the two roles on the managed Postgres (see `docker/init/01-roles.sql`) and run migrations with the `migrator` URL.
2. Point the app at the **pooled** connection string as `app_user`. Keep `set_config(..., true)`, which is safe in transaction mode.
3. Set `APP_URL` to your real https URL. It is both the Origin allowlist and the cookie base URL.
4. Check how your platform sets the client IP header and adjust `advanced.ipAddress.ipAddressHeaders` in `auth.ts`
   (for example `cf-connecting-ip` behind Cloudflare). Only use a header the platform overwrites.
5. Serverless means many short-lived instances: the Redis-backed limits and sessions already handle that, but lower `max` in `db.ts` (for example 3) or you will exhaust Postgres connections.

### Option B: one server with Docker Compose

```bash
cp .env.example .env.prod     # then set the values below
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

`.env.prod` needs: `APP_DOMAIN` (example.com), `APP_URL` (https://example.com), `BETTER_AUTH_SECRET` (`openssl rand -base64 32`),
`POSTGRES_PASSWORD`, `MIGRATOR_PASSWORD`, `APP_USER_PASSWORD`, `REDIS_PASSWORD`. Point your DNS A record at the server first so Caddy can get a certificate.

Startup order: Postgres (creates roles on first boot) -> `migrate` runs once -> two `app` replicas -> Caddy.
Only Caddy publishes ports. Back up the `pgdata` volume (for example a nightly `pg_dump`) and test the restore.

### Production checklist

- [ ] `requireEmailVerification: true` in `auth.ts` and a real `sendVerificationEmail` and `sendInvitationEmail`
- [ ] Strong unique passwords for the three database roles and Redis
- [ ] `APP_URL` is https. Cookies become `Secure` automatically
- [ ] App unreachable except through the proxy (firewall everything but 80/443)
- [ ] Log shipping and alerts on `/readyz` failures and on rising 429/401/403 counts
- [ ] Backups configured and a restore actually tested
- [ ] Third-party GitHub Actions pinned to commit SHAs

---

## 9. What is NOT included, and what I did not verify

**Not included** (deliberately, to keep this readable): SMS/phone OTP login, two-factor auth, SAML/enterprise SSO, password reset emails,
email verification, metrics endpoint and OpenTelemetry tracing, Sentry, Playwright browser tests, PgBouncer in the compose files,
a real invitation email, per-tenant billing, soft delete, an admin UI for roles. Better Auth has plugins for most of these (`phoneNumber`, `twoFactor`, `sso`).

**What I actually ran** (in a sandbox with PostgreSQL 16 and Redis installed directly, no Docker): migrations from scratch, `tsc`, `next build`
(also with placeholder env and unreachable databases, like the Dockerfile does), the production server, the 14 RLS tests and the 8 e2e tests, and the standalone server output.

**What I did not run**: the `Dockerfile`, both compose files, `Caddyfile` and the GitHub Actions workflow (no Docker or GitHub in my environment),
Google login, and the UI in a real browser (I tested the API and the served HTML, not clicking through). Expect to fix small things there on first run.
The Caddy `dynamic a` upstream block in particular should be checked against the Caddy docs for your version.

Be aware: Better Auth is younger than alternatives. Pin its version (done), read its changelog before upgrading, and rerun
`npm run auth:schema` after upgrading or adding a plugin. It prints only the missing SQL, which you put into a new numbered file in `migrations/`.

---

## 10. How to rebuild this yourself

Do not copy files. Rebuild in this order, and after each step **break it on purpose** to see the protection work.

1. **Roles and database.** Write `01-roles.sql` from memory. Then connect as `postgres` and as `app_user` and compare what each can do.
2. **A tenant table with RLS.** Create `projects`, enable RLS, write one `SELECT` policy.
   *Break it*: forget `FORCE`, connect as the owner, see all rows. Connect as `app_user` without context, see zero rows.
3. **`withTenant`.** Write it, then write the leak test: change `true` to `false` in `set_config` and show context surviving `COMMIT` on a reused connection.
4. **INSERT/UPDATE/DELETE policies.** Remove `WITH CHECK` from the update policy and move a row to another org.
5. **Auth.** Install Better Auth with email + password, migrate with `npm run auth:schema`, add the organization plugin.
   Then write `requireTenant` and wire it to `withTenant`. *Break it*: read `orgId` from the request body and note that RLS now enforces attacker-chosen data.
6. **Route hardening.** Add Zod (try removing `.strict()` and sending `org_id`), then the Origin check (call from a page on another origin), then rate limiting (run two instances, see in-memory limiting fail and Redis succeed).
7. **CSP.** Start in report-only, add a nonce, then inject a `<script>` and watch it get blocked.
8. **Performance.** Seed a million rows across a thousand orgs, run `EXPLAIN (ANALYZE, BUFFERS)` with and without the `(org_id, created_at)` index, with and without the `(SELECT ...)` wrapper in the policy.
9. **Isolation levels.** Reproduce write skew with two `psql` sessions and the "5 members" rule, then fix it with `SERIALIZABLE` and a retry.
10. **Ship.** Dockerfile, compose, CI. Make CI fail by committing a fake secret and see gitleaks catch it.

Review checklist for any AI-written change to this codebase:

- Does every tenant table have `org_id`, `ENABLE` **and** `FORCE` RLS, and policies for each command?
- Is the app still connecting as `app_user`?
- Does `org_id` come from `requireTenant()` and never from the request?
- Is `set_config` still `true` (local), and are queries running on the `client` inside `withTenant`?
- Is there a Zod schema (with `.strict()`) on every new body, param and query?
- Does every new state-changing route sit under `/api/` so `proxy.ts` checks its Origin?
- Is there a rate limit on anything expensive or abusable?
- Did a test get added that tries to read or write across tenants?

---

## 11. Troubleshooting

| Symptom | Cause |
| --- | --- |
| Queries return zero rows but data exists | context not set, you used `pool.query` instead of the `client` inside `withTenant`, or the active org is not set |
| `new row violates row-level security policy` | the row's `org_id`/`owner_id` differs from the context. Usually the intended protection working |
| Tests pass but you suspect RLS is not applied | check the role: `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user` and `relforcerowsecurity` on the table |
| `permission denied for table ...` | table created by another role. Create tables only through migrations as `migrator`, so default privileges apply |
| Page loads but is blank / scripts blocked | CSP nonce mismatch: a page was statically rendered, or something strips the CSP header (a CDN or proxy) |
| `403 Cross-origin request blocked` from your own frontend | `APP_URL` does not match the URL in the browser exactly (scheme, host, port) |
| Rate limits do nothing in dev | no `X-Forwarded-For` header, so there is no client IP to key on. The e2e tests send one |
| Everyone logged out after deploy | `BETTER_AUTH_SECRET` changed |
| Roles are missing in Docker | the init script only runs on an empty volume: `docker compose down -v`, then up again |
