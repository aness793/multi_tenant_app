# syntax=docker/dockerfile:1
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# One-shot image that runs the SQL migrations as the table owner (migrator).
FROM deps AS migrate
COPY migrations ./migrations
CMD ["node", "node_modules/node-pg-migrate/bin/node-pg-migrate.js", "up", \
     "--database-url-var", "MIGRATION_DATABASE_URL", "-m", "migrations", "--migration-file-language", "sql"]

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# `next build` imports our modules, so env validation needs values to exist. They are
# throwaway placeholders. Nothing connects at build time and nothing is baked into the image.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    REDIS_URL=redis://localhost:6379 \
    BETTER_AUTH_SECRET=build-time-placeholder-build-time-placeholder \
    APP_URL=http://localhost:3000
RUN npm run build

# Final image: only the standalone server, running as a non-root user.
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
USER app
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.js"]
