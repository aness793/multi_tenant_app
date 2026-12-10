-- Up Migration

-- ---------------------------------------------------------------------------
-- Helpers that read the per-transaction context set by withTenant().
-- NULLIF turns "" into NULL: after a transaction that set a custom setting ends,
-- Postgres can return '' (not NULL) for it in the same connection.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_user_id() RETURNS text LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.current_user_id', true), '') $$;
CREATE FUNCTION app_org_id() RETURNS text LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.current_org_id', true), '') $$;
CREATE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.current_role', true), '') $$;

-- ---------------------------------------------------------------------------
-- Tenant tables. Every one has org_id. That column IS the tenancy model.
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     text NOT NULL REFERENCES organization (id) ON DELETE CASCADE,
  owner_id   text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- org_id FIRST: every query is filtered by org, so the index must start with it.
CREATE INDEX projects_org_created_idx ON projects (org_id, created_at DESC);

CREATE TABLE audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     text NOT NULL REFERENCES organization (id) ON DELETE CASCADE,
  actor_id   text NOT NULL,
  action     text NOT NULL,
  target_id  text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_created_idx ON audit_log (org_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Row Level Security.
-- ENABLE  = policies apply to normal roles.
-- FORCE   = policies ALSO apply to the table owner (migrator). Without FORCE, anyone
--           connecting as the owner silently bypasses every policy.
-- (Superusers and roles with BYPASSRLS always bypass. app_user has neither.)
-- The (SELECT fn()) wrapper makes Postgres evaluate the function once per query
-- instead of once per row.
-- ---------------------------------------------------------------------------
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE  ROW LEVEL SECURITY;

CREATE POLICY projects_select ON projects FOR SELECT
  USING (org_id = (SELECT app_org_id()));

CREATE POLICY projects_insert ON projects FOR INSERT
  WITH CHECK (org_id = (SELECT app_org_id()) AND owner_id = (SELECT app_user_id()));

CREATE POLICY projects_update ON projects FOR UPDATE
  USING      (org_id = (SELECT app_org_id()))
  WITH CHECK (org_id = (SELECT app_org_id()));

-- Only the owner of a project, or an org owner/admin, can delete it.
CREATE POLICY projects_delete ON projects FOR DELETE
  USING (
    org_id = (SELECT app_org_id())
    AND (owner_id = (SELECT app_user_id()) OR (SELECT app_role()) IN ('owner', 'admin'))
  );

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE  ROW LEVEL SECURITY;

CREATE POLICY audit_select ON audit_log FOR SELECT
  USING (org_id = (SELECT app_org_id()));
CREATE POLICY audit_insert ON audit_log FOR INSERT
  WITH CHECK (org_id = (SELECT app_org_id()) AND actor_id = (SELECT app_user_id()));
-- No UPDATE or DELETE policy on audit_log = nobody can change or remove entries.

-- Down Migration
DROP TABLE IF EXISTS audit_log, projects CASCADE;
DROP FUNCTION IF EXISTS app_user_id(), app_org_id(), app_role();
