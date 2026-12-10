-- Runs once, as the Postgres superuser, the first time the container starts.
-- In production you create these roles yourself (see README, "Database roles").
--
-- migrator : owns the tables, runs migrations. Never used by the running app.
-- app_user : what the running app connects as. Cannot bypass RLS, cannot alter schema.

CREATE ROLE migrator LOGIN PASSWORD 'migrator_dev_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE;

CREATE ROLE app_user LOGIN PASSWORD 'app_dev_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- migrator owns the database, so it can create tables in the public schema.
ALTER DATABASE app OWNER TO migrator;

GRANT CONNECT ON DATABASE app TO app_user;
GRANT USAGE ON SCHEMA public TO app_user;

-- Every table or sequence migrator creates from now on is automatically usable by app_user.
-- This is what stops you from forgetting a GRANT after each migration.
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user;
