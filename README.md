# RentOk minimal LLM gateway

Phase 2 provides PostgreSQL readiness and authenticated virtual key management. Chat, atomic admission, spend reporting, fallback and public deployment are pending. Virtual authentication runs only in isolated tests until a budgeted gateway route exists.

## Local setup

Use Node 22.12+ on the 22 LTS line, npm and PostgreSQL. Tested on Node 22.17.1, npm 10.9.2 and PostgreSQL 18. Prefer the [22.24.0 security release](https://nodejs.org/en/blog/release/v22.24.0) or a later patched 22.x before deployment. All project code uses JavaScript ES modules.

1. Run `npm ci --engine-strict`. The lockfile and override pin [patched Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw) for Prisma's configuration dependency.
2. Provision separate local databases named `rentok_dev` and `rentok_test`. Give each its own migration-capable owner and restrict cross-database access.
3. Copy `.env.example` to `.env` and `.env.test` only when absent. Set DATABASE_URL in each privately using the corresponding database and URL-encoded credentials. Use NODE_ENV=test in .env.test. Local URLs require an explicit database and no query options. Never use production credentials in either file.
4. For a fresh development setup run `npm run admin:generate` once. It writes an adm_ credential with 32 random bytes encoded as 64 lowercase hex digits directly into .env. It refuses to replace an existing secret. The current workspace is already configured. Never print or commit this value. Production requires a separate random credential injected by the secret manager. Tests generate independent credentials in memory.
5. Run the following from the project root. In Windows PowerShell use npm.cmd if script execution is disabled.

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
npm.cmd run db:local:status
npm.cmd run db:local:start
npm.cmd start
```

Run start only when status indicates the cluster is stopped. After stopping the app, use `npm.cmd run db:local:stop` to disconnect clients and shut down that cluster. These utilities target only the existing Windows development data directory. Never use them for production. Before deployment update Node within the supported 22 LTS line to a patched release and retest.

Git may flag the sandbox-owned .git directory when run as the Windows account. After checking the repository path and ownership, use a per-command exception such as `git -c "safe.directory=D:/RentOk Assignemnt" status`. Replace status with the intended Git command. This leaves global configuration unchanged.

## Configuration

| Variable | Use |
| --- | --- |
| DATABASE_URL | Required PostgreSQL connection URI |
| ADMIN_API_KEY | Required by the server. Use the local generator or inject an independently generated production secret |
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

## Admin API

All three routes require Authorization with a Bearer admin credential. Missing, malformed or invalid credentials return 401 INVALID_ADMIN_CREDENTIAL. Authentication runs before JSON parsing. Send JSON up to 32 KiB. Invalid bodies, fields, identifiers and pagination return 400 INVALID_REQUEST. Oversized bodies return 413. Database unavailability returns 503. Responses include requestId and use Cache-Control no-store.

| Route | Behavior |
| --- | --- |
| POST /admin/keys | 201. Only name (trimmed, 1–100 characters, no gateway credentials) and requestLimit (integer 1–2147483647). Save data.apiKey securely now. It cannot be retrieved later. |
| GET /admin/keys | 200. Safe metadata ordered by ascending UUID. Default limit 20, maximum 50. Pass nextCursor as after until null. Concurrent inserts can require a fresh scan. |
| PATCH /admin/keys/:id | 200. Send requestLimit, isActive or both. Missing UUID resource returns 404 KEY_NOT_FOUND. No deletion or name changes. |

The following PowerShell examples use curl.exe with headers passed through stdin. Start the server first. The first command loads the generated local credential into a shell variable without printing it. Keep the creation result private and transfer the new key to secure storage before clearing it.

```powershell
$base = 'http://127.0.0.1:3000/admin/keys'
$header = (Get-Content .env | Where-Object { $_ -match '^ADMIN_API_KEY=adm_' }) -replace '^ADMIN_API_KEY=', 'Authorization: Bearer '
$create = 'data = "{\"name\":\"Development Client\",\"requestLimit\":100}"'
$created = @("header = ""$header""", $create) | curl.exe -fsS -K - -H "Content-Type: application/json" $base | ConvertFrom-Json
$id = $created.data.id
$page = $header | curl.exe -fsS -H '@-' "$($base)?limit=20" | ConvertFrom-Json
$page.data
$change = 'data = "{\"requestLimit\":150,\"isActive\":false}"'
$updated = @("header = ""$header""", $change) | curl.exe -fsS -K - -X PATCH -H "Content-Type: application/json" "$base/$id" | ConvertFrom-Json
$updated.data
Remove-Variable header,created
```

A limit below consumed usage returns 409 BUDGET_LIMIT_BELOW_USAGE and applies neither field. Changing limits or reactivating with isActive true preserves usage. Revocation blocks subsequent authentication and preserves history. It cannot cancel previously admitted work. Virtual authentication returns 401 INVALID_API_KEY for invalid and inactive keys. It never spends budget. There is no public virtual-key probe or chat endpoint.

The shared admin credential has broad authority and no individual attribution. Replace a lost virtual key by disabling it and issuing another. Store secrets outside names and logs. Use HTTPS for remote access.
