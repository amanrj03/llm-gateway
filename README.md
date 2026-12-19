# RentOk minimal LLM gateway

Phase 1 provides an Express readiness endpoint and PostgreSQL schema for a future budgeted chat proxy. Key management, chat, spend reporting, fallback and public deployment are pending.

## Local setup

Use Node 22.12+ on the 22 LTS line, npm and PostgreSQL. Tested on Node 22.17.1, npm 10.9.2 and PostgreSQL 18. Prefer the [22.24.0 security release](https://nodejs.org/en/blog/release/v22.24.0) or a later patched 22.x before deployment. All project code uses JavaScript ES modules.

1. Run `npm ci --engine-strict`. The lockfile and override pin [patched Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw) for Prisma's configuration dependency.
2. Provision separate local databases named `rentok_dev` and `rentok_test`. Give each its own migration-capable owner and restrict cross-database access.
3. Copy `.env.example` to `.env` and `.env.test` only when absent. Set DATABASE_URL in each privately using the corresponding database and URL-encoded credentials. Use NODE_ENV=test in .env.test. Local URLs require an explicit database and no query options. Never use production credentials in either file.
4. Run the following from the project root. In Windows PowerShell use npm.cmd if script execution is disabled.

```sh
npm run db:validate
npm run db:generate
npm run db:migrate
npm run db:migrate:test
npm test
npm start
```

The test migration script selects .env.test via the npm lifecycle event. The database tests also read .env.test directly. The development CLI and server load .env with existing process variables taking precedence. Keep shell overrides clear when switching environments. The migration includes database checks beyond the Prisma schema. Apply it with migrate deploy.

### Existing Windows workspace

The project-only PostgreSQL 18 cluster uses 127.0.0.1 port 55432. Its data and owner password file are in ignored tmp/. Keep that directory private and intact. Do not clean it as disposable build output. The cluster is independent of the Windows service on 5432. If it is stopped after a reboot, run this from the workspace in PowerShell.

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe' -D tmp/pgdata -l tmp/postgres.log -o '-h 127.0.0.1 -p 55432' -w start
```

## Configuration

| Variable | Use |
| --- | --- |
| DATABASE_URL | Required PostgreSQL connection URI |
| NODE_ENV | development by default, test or production. Only production binds to all interfaces |
| PORT | 3000 by default, 1–65535 |
| LOG_LEVEL | info by default, also debug, warn, error or fatal |
| PROVIDER_TIMEOUT_MS | 8000 default, validated for later provider integration |
| REQUEST_DEADLINE_MS | 20000 default, validated for later chat handling |

Both timeout settings accept positive integer milliseconds up to 120000. Neither controls health checks.

## Readiness

```sh
curl -i http://127.0.0.1:3000/health
```

GET /health performs SELECT 1 with a three-second response bound. Expect HTTP 200 with status ok and requestId or HTTP 503 with error.code DATABASE_UNAVAILABLE. The X-Request-Id header matches the JSON requestId. Readiness checks connectivity only. It does not validate migration state. Unknown routes return 404.

The app builds middleware in src/app.js. The server owns the listener and Prisma lifecycle. SIGINT and SIGTERM stop admission and drain connections with a ten-second shutdown limit. Logs contain route templates and safe operational metadata. Never send arbitrary errors, messages, request objects or credentials to the logger.

See [design review](DECISIONS.md), [plan](docs/IMPLEMENTATION-PLAN.md) and [AI log](AI-LOG.md).
