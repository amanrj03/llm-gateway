# RentOk minimal LLM gateway

Phase 4 provides PostgreSQL readiness, authenticated virtual key management, a private Gemini adapter and atomic admission with durable pending requests. Public chat, provider-attempt accounting, fallback and deployment are pending. Only an isolated test application connects virtual authentication to admission and a provider spy.

## Request budgets

The internal [admission service](src/modules/budget/budget.service.js) accepts a verified key ID and a server-generated request UUID after chat validation. PostgreSQL rechecks active status and available capacity while incrementing the counter. The same transaction creates a pending UsageLog. Each committed admission consumes one lifetime unit, even if later processing fails. No automatic reset or refund exists. A future fallback shares the original admission. Request counts do not cap monetary spend.

Invalid credentials or bodies, inactive keys, exhausted keys and rolled-back transactions consume nothing. Client retries have fresh IDs and can spend additional units. A crash after commit leaves a consumed unit and visible pending record. Never replay an uncertain commit automatically.

The test pipeline returns 401 INVALID_API_KEY for missing or disabled credentials, 400 INVALID_REQUEST for invalid chat data, 429 BUDGET_EXHAUSTED without Retry-After, 503 DATABASE_UNAVAILABLE for connectivity failures and 500 INTERNAL_ERROR for unexpected failures. Rejections never dispatch. No public chat endpoint exists.

Run `npm test -- tests/budget.test.js` with the migrated local rentok_test database. Tests use two connection pools, observe real PostgreSQL lock waits, and clean up only keys created by that suite and their logical records. They never contact a provider.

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
| GEMINI_API_KEY | Required only on Gemini invocation. Store privately |
| GEMINI_MODEL | Defaults to gemini-3.1-flash-lite. Other IDs require access and pricing checks |
| PROVIDER_TIMEOUT_MS | 8000 default per Gemini call, including response consumption |
| REQUEST_DEADLINE_MS | 20000 default overall bound. An earlier shared deadline takes precedence |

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

## Private Gemini integration

Read Google's [key instructions](https://ai.google.dev/gemini-api/docs/api-key). In [AI Studio](https://aistudio.google.com/apikey), select or import an eligible project, create a key and set GEMINI_API_KEY privately in the ignored .env file. Remove any placeholder. Existing process variables take precedence. Confirm [region](https://ai.google.dev/gemini-api/docs/available-regions), [billing tier](https://ai.google.dev/gemini-api/docs/billing) and [project quotas](https://ai.google.dev/gemini-api/docs/rate-limits) before use. Google lists free-tier text generation for this model. The project's actual access and charges require verification. Do not enable paid billing without authorization.

After confirming free access or explicitly approving charges, run `npm run smoke:gemini` once. This CLI sends a fixed greeting request capped at 64 output tokens. It prints a short answer preview and normalized metrics to the private terminal. Avoid redirecting it to application logs. No automatic retry. The automated suite mocks fetch and needs no Google credential.

The adapter sends the supplied conversation, including system instructions, to Google. Avoid sensitive content. Review the applicable provider terms before use. The adapter neither logs nor persists messages or responses. No Gemini routes are mounted.

### Internal contract

Pass a strict object to generateGemini with messages and optional maxOutputTokens (default 256, maximum 1024). Supply 1–16 messages, each with role and nonblank text content up to 4000 UTF-16 code units. An optional first system message maps to systemInstruction. Remaining turns alternate user and assistant, beginning and ending with user. Assistant maps to model. Future HTTP requests must also respect 32 KiB. No tools, media, streaming or arbitrary settings.

Example fixture only, independent of any live result

```json
{
  "provider": "gemini",
  "configuredModel": "gemini-3.1-flash-lite",
  "actualModel": "gemini-3.1-flash-lite",
  "upstreamStatus": 200,
  "text": "Example answer",
  "finishReason": "stop",
  "usage": {
    "inputTokens": 1000,
    "outputTokens": 100,
    "thinkingTokens": 50,
    "cachedInputTokens": 200,
    "totalTokens": 1150
  },
  "estimatedCost": "0.0004300000",
  "currency": "USD",
  "latencyMs": 500
}
```

### Google references checked 19 December 2026

The [stable model](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) uses [generateContent](https://aistudio.google.com/api-reference/generate-content/generate-content) with x-goog-api-key on the fixed Google origin. See the [response reference](https://ai.google.dev/api/generate-content) for finish and usage fields. STOP maps to stop, MAX_TOKENS with visible text maps to length. Thought parts are omitted. Safety blocks, empty output and unexpected finish reasons never return partial answers.

| usageMetadata field | Normalized field | Treatment |
| --- | --- | --- |
| promptTokenCount | inputTokens | Includes cache hits |
| cachedContentTokenCount | cachedInputTokens | Subtract from regular input before applying cached rate |
| candidatesTokenCount | outputTokens | Generated candidates, independent of displayed text length |
| thoughtsTokenCount | thinkingTokens | Add once to billable output |
| totalTokenCount | totalTokens | Cross-check only, never an extra charge |

[Standard text pricing](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite) in USD per million tokens is 0.25 regular input, 0.025 cached input and 1.50 output including thoughts. No context-length tiers for this selected standard text rate. The fixture costs (800 × 0.25 + 200 × 0.025 + 150 × 1.50) / 1000000 = 0.0004300000 USD. Integer nanodollars are exact for these rates. A trailing zero gives ten decimal places without rounding.

Missing fields remain null. For estimates only, omitted cache hits follow the [Google cache example](https://ai.google.dev/gemini-api/docs/caching) and use the regular rate. Missing thinking counts require a total equal to input plus candidates to infer no extra output. Missing essential counts, inconsistent totals, tool usage and absent or unpriced modelVersion give null cost. No explicit cache storage, batch pricing, discounts, invoice reconciliation or free-tier adjustments. A positive list-price estimate can coexist with zero actual charges.

### Failure behavior

One abort signal combines caller cancellation with the shortest applicable timeout, including an optional absolute deadlineAt in Unix milliseconds. Aborting locally cannot guarantee remote cancellation or prevent billing. See [troubleshooting](https://ai.google.dev/gemini-api/docs/troubleshooting) and [Google error structure](https://google.aip.dev/193).

| Outcome | Code suffix after PROVIDER_ | Future fallback candidate |
| --- | --- | --- |
| Network failure or per-call timeout | NETWORK_ERROR, TIMEOUT | Yes, if time remains |
| 429 or 500/502/503/504 | RATE_LIMITED, UNAVAILABLE | Yes, if time remains |
| Invalid key details, 401/403 or 404 | AUTH_ERROR, MODEL_UNAVAILABLE | No |
| Bad request, missing configuration or billing precondition | INVALID_REQUEST, CONFIG_ERROR | No |
| Refusal, unexpected body or other HTTP status | SAFETY_BLOCKED, INVALID_RESPONSE, HTTP_ERROR | No |
| Caller abort or overall timeout | CANCELLED, DEADLINE_EXCEEDED | No |

ProviderError carries sanitized status, timing, usage and cost where known. Never forward exception objects to clients. Fallback eligibility is metadata only. This phase has no fallback implementation.
