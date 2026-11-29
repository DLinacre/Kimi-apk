# K3 TaskFlow

**Work in progress — not suitable for production or real organisational data.** This repository currently contains an experimental TypeScript/Express/PostgreSQL backend, not a complete task-management product. The Android/iOS/web application, durable offline client, push delivery and a verified Kimi K3 integration have not been built.

## Current state

The backend contains migrations and early API modules for authentication, tasks, requests/workflows, dashboards, analytics, reports, notifications and other areas. These are incomplete and have not been security-reviewed. In particular, task visibility and cross-tenant relationship checks need a comprehensive review, task edits and background jobs need real PostgreSQL concurrency testing. Do not rely on the API for security or data integrity yet.

Sync and backup endpoints are **disabled by default**. Their implementations are incomplete: the sync protocol lacks a durable cursor, offline creation, idempotency and a client; the backup does not capture and restore all relational data. Neither is a working recovery or offline solution. For development tests only, they can be enabled with `ENABLE_EXPERIMENTAL_SYNC=true` and `ENABLE_EXPERIMENTAL_BACKUP=true`.

The default AI provider is a deterministic keyword heuristic, not a language model. No Kimi K3 inference has been integrated or tested. Optional remote provider configuration would send submitted text to the configured service; configure it only with informed consent. See [research and limitations](docs/research.md).

## Backend development

Requires Node.js 22 and PostgreSQL 16. From `backend/`:

```sh
npm ci
cp .env.example .env
# Set DATABASE_URL and a unique, random APP_SECRET (32+ characters).
npm run migrate
npm run dev
```

`GET /health` checks database connectivity. Run `npm run typecheck`, `npm run build`, and `npm test` for the current checks. The tests use pg-mem and **do not replace PostgreSQL integration, concurrency, security, device, or recovery testing**. CI also applies the migrations to PostgreSQL; its result depends on the actual GitHub Actions run.

An unverified development Compose configuration is in `backend/docker-compose.yml`. With Docker installed, set `POSTGRES_PASSWORD` to a URL-safe alphanumeric secret and `APP_SECRET` to a separate random secret of at least 32 characters, then run `docker compose up --build` in `backend/`. It creates a persistent database volume and exposes the API on port 4000. Docker and PostgreSQL were not available in the development sandbox, so this configuration has not been run here. Do not expose it to the internet or use it for production.

See [implementation status](docs/status.md) for remaining work. There is no APK or Android build procedure yet.
