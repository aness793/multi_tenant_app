// Defaults match docker-compose.yml, so `docker compose up -d` then `npm test` just works.
// In CI the same variables are set by the workflow and these defaults are ignored.
const d: Record<string, string> = {
  DATABASE_URL: "postgres://app_user:app_dev_pw@127.0.0.1:5432/app",
  MIGRATION_DATABASE_URL: "postgres://migrator:migrator_dev_pw@127.0.0.1:5432/app",
  REDIS_URL: "redis://127.0.0.1:6379",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123456",
  APP_URL: "http://localhost:3000",
  LOG_LEVEL: "error",
};
for (const [k, v] of Object.entries(d)) process.env[k] ??= v;
