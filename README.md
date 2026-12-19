# RentOk minimal LLM gateway

**[Check live readiness](https://rentok-llm-gateway-xioe.onrender.com/health)** · [Source](https://github.com/amanrj03/llm-gateway) · [Deployment and rollback](docs/DEPLOYMENT.md)

One Render Free Docker instance in Singapore serves the protected gateway with Neon PostgreSQL in the same region. Gemini is primary and Groq fallback is enabled. Each admitted chat spends one lifetime request unit, even when fallback runs. Administrative usage reports retain each attempt's price snapshot where available.

```bash
export GATEWAY_URL=https://rentok-llm-gateway-xioe.onrender.com
curl -i "$GATEWAY_URL/health"
```

Expect HTTP 200 with status ok and a request ID. The root path returns 404 by design. Allow about a minute for the free host to wake after inactivity. Health checks PostgreSQL without calling a model.

## Evaluator access

The evaluator key has not yet been issued. Keep virtual keys private. Never use administrative or provider credentials in the following example.

After release, set GATEWAY_URL to the verified HTTPS origin without a trailing slash. Supply EVALUATOR_API_KEY through a private environment. This Bash example keeps the bearer out of curl's argument list. Disable shell tracing. The second command spends one request from the proposed ten-request lifetime allowance and can contact both providers.

```bash
curl -fsS "${GATEWAY_URL:?}/health"
printf 'Authorization: Bearer %s\n' "${EVALUATOR_API_KEY:?}" | \
  curl -fsS --header @- -H 'Content-Type: application/json' \
    --data '{"messages":[{"role":"user","content":"Say hello."}],"maxOutputTokens":64}' \
    "${GATEWAY_URL:?}/v1/chat/completions"
```

### Verification history

20 December 2026 · Render deployed [bcba295](https://github.com/amanrj03/llm-gateway/commit/bcba295e41d9aa153ea1366e71b6f59d238f948d) with Linux Node 22.24.0 as a non-root user. Both production migrations and HTTPS readiness passed. Invalid credentials, role separation, key creation, listing, updates, strict validation, no-store headers and revocation were verified. The temporary key was disabled with zero consumed units, logical requests or attempts. Production generation, fallback execution and live spend remain untested.

Phase 7 passed 130/130 tests on Windows with Node 22.17.1 and an isolated Node 22.24.0 on 19 December 2026. The suite used real local PostgreSQL and mocked provider HTTP. No live Phase 7 calls. The project cluster restarted with the same development usage and attempt checksums. Both npm audits reported zero known vulnerabilities. Docker execution is blocked by the unavailable local Linux engine. See the [developer review checklist](docs/SECURITY-REVIEW.md).

Phase 3 exercised the Gemini adapter directly with one live call (1,264 ms). Phase 5 exercised the protected HTTP route and PostgreSQL accounting. The Phase 6 automated suite passed 113/113 with both providers mocked. The separate Phase 6 check below contacted only Groq.

#### Phase 6 private fallback verification

On 19 December 2026 the loopback gateway intercepted Gemini locally and supplied a synthetic HTTP 429. A separate database connection saw the failed primary and pending Groq attempt before dispatch. Groq accepted one request for `openai/gpt-oss-20b` with low reasoning effort and a 64-token cap. The gateway returned HTTP 200 with visible text and finish reason `stop`. Groq latency was 1,000 ms and logical latency was 1,040 ms.

Groq reported 78 input and 17 completion tokens (95 total). The 7 reasoning tokens were included in the 17. Cache usage stayed null. The successful attempt and admin known subtotal both showed USD 0.0000193800 at list prices. The synthetic attempt had unknown cost in storage and zero real traffic. Actual billing was not measured. One unit covered both attempts. Exhaustion returned 429 and revoked access returned 401 without further provider execution. Fallback remains disabled by default.

#### Phase 5 live verification

On 19 December 2026 one authorized local gateway request returned HTTP 200 from Gemini. Provider latency was 702 ms and the recorded logical interval was 735 ms. Google reported 8 input, 2 output and 10 total tokens. The USD 0.0000050000 list-price estimate matched the stored amount and administrative report. There was exactly one real provider call, one consumed budget unit, one logical record and one attempt. Exhaustion returned 429 and revocation returned 401 with no further provider calls. This single observation cannot establish typical latency or availability.

## Request budgets

The internal [admission service](src/modules/budget/budget.service.js) accepts a verified key ID and a server-generated request UUID after chat validation. PostgreSQL rechecks active status and available capacity while incrementing the counter. The same transaction creates a pending UsageLog. Each committed admission consumes one lifetime unit, even if later processing fails. No automatic reset or refund exists. Fallback shares the original admission. Request counts do not cap monetary spend.

Invalid credentials or bodies, inactive keys, exhausted keys and rolled-back transactions consume nothing. Client retries have fresh IDs and can spend additional units. A crash after commit leaves a consumed unit and visible pending record. Never replay an uncertain commit automatically.

Chat returns 401 INVALID_API_KEY for missing or disabled credentials, 400 INVALID_REQUEST for invalid chat data, 413 for oversized bodies, 429 BUDGET_EXHAUSTED without Retry-After, 503 DATABASE_UNAVAILABLE for connectivity failures and 500 INTERNAL_ERROR for unexpected failures. Rejections never dispatch.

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
| GEMINI_API_KEY | Required at production startup and for Gemini invocation. Store privately |
| GEMINI_MODEL | Defaults to gemini-3.1-flash-lite. Other IDs require access and pricing checks |
| FALLBACK_ENABLED | Exact string true or false. Defaults to false for Gemini alone |
| GROQ_API_KEY | Private server credential required only when fallback is enabled |
| GROQ_MODEL | openai/gpt-oss-20b by default. Also accepts openai/gpt-oss-120b |
| PROVIDER_TIMEOUT_MS | 8000 default per provider call, including response consumption |
| REQUEST_DEADLINE_MS | 20000 default overall bound. An earlier shared deadline takes precedence |
| MAX_KEY_REQUEST_LIMIT | 1000 default. Positive integer up to 2147483647 |
| KEY_RATE_LIMIT_REQUESTS | 10 per authenticated key per window. Maximum 1000000 |
| KEY_RATE_LIMIT_WINDOW_MS | 60000 ms fixed window. Maximum 86400000 |
| MAX_CONCURRENT_REQUESTS_PER_KEY | 2 simultaneous logical executions per key. Maximum 10000 |
| MAX_CONCURRENT_INFERENCE_REQUESTS | 10 simultaneous logical executions across the instance. Maximum 10000 |

Both timeout settings accept positive integer milliseconds up to 120000. Neither controls health checks.

## Single-instance security policy

All five limit settings require positive integers. Issue or change a lifetime request budget within the configured ceiling. A larger value within the database integer range returns 400 REQUEST_LIMIT_EXCEEDED. Older oversized keys retain their existing allowance. List and disable them before lowering a ceiling, then reduce their limit to at least the consumed amount. If consumption already exceeds the ceiling, keep the key disabled and issue a replacement or explicitly raise the ceiling. Never reset usage to make it fit.

After the server assigns a UUID, chat applies a shared pre-authentication ceiling of 100 requests per one-second fixed window. This bounds virtual-key lookup traffic without collecting addresses. Express proxy trust stays off. Forwarded addresses cannot change the counters. An attacker can exhaust shared capacity, so use platform edge controls on all routes, including health and admin. Admin endpoints require their own bearer credential. Restrict admin reachability at the edge where possible.

Virtual authentication precedes the 32 KiB JSON parser and strict schema. Malformed JSON returns 400 and unsupported media or encoding returns 415 UNSUPPORTED_MEDIA_TYPE. Responses use no-store, nosniff, no-referrer, same-origin resource policy and restrictive CSP. No browser CORS permission is granted. Terminate HTTPS at the edge and enforce HTTPS redirects there. Transport limits are 16 KiB headers, 10 s header receipt, 30 s request receipt, 5 s idle keep-alive, 100 requests per socket and 256 connections. HTTP parser rejections can occur before Express assigns an ID.

Valid chat consumes a short-term slot even if concurrency, configuration or persistent budget checks later reject it. Fixed windows start together per map on a monotonic clock. The first request after expiry clears the map and opens the next window. At most 10000 authenticated IDs are retained. The next new ID is refused until expiry. A boundary can allow two bursts. Process restart clears all local counters. Multiple instances or overlapping deployments multiply capacity.

| Response | Meaning |
| --- | --- |
| 429 AUTH_RATE_LIMIT_EXCEEDED | Shared chat window full |
| 429 RATE_LIMIT_EXCEEDED | Authenticated key window full |
| 429 KEY_CONCURRENCY_EXCEEDED | Key already at capacity |
| 503 GATEWAY_OVERLOADED | Instance busy, draining or rate map full |

Only the two window errors include Retry-After, rounded up to seconds. Concurrency checks run synchronously, key first and global second. Both counts increment together or neither changes. No queue. Provider configuration and deadline checks precede atomic admission. A finally block returns both permits after the route finishes its work, including fallback and accounting. PostgreSQL remains authoritative for lifetime units. No rejection before committed admission consumes a unit.

## Production and Docker

Use a clean checkout and explicit NODE_ENV=production. Inject a credentialed PostgreSQL URL with a database name, percent-encoded credentials and verified TLS for remote connections. Use a dedicated runtime role with only necessary read, insert and update privileges. Use a separate migration role. Supply a new high-entropy ADMIN_API_KEY, GEMINI_API_KEY and the intended model. Enable FALLBACK_ENABLED=true only with GROQ_API_KEY and the selected GROQ_MODEL. Invalid settings stop startup with field names. Syntax checks cannot establish provider entitlement. Avoid debug logging, secret build arguments and committing environment files.

Run migrations once from a trusted release environment with the full lockfile install, production environment and migration URL. The slim runtime omits the Prisma CLI. The build generates the client from the schema without database credentials and installs runtime dependencies with npm ci --omit=dev. The final non-root process runs Node directly.

```sh
npm ci
npm run db:migrate
docker build -t rentok-gateway:local .
docker run --rm --stop-timeout 30 -p 127.0.0.1:3000:3000 \
  -e DATABASE_URL -e ADMIN_API_KEY -e GEMINI_API_KEY -e GEMINI_MODEL \
  -e FALLBACK_ENABLED -e GROQ_API_KEY -e GROQ_MODEL rentok-gateway:local
```

For private container verification supply an isolated container-reachable PostgreSQL database and disposable test credentials. Run only the readiness probe below. The host loopback address inside a container refers to that container. Use the platform PORT for deployment. Recheck the base image patch and rebuild before release. See [hosting and approval steps](docs/IMPLEMENTATION-PLAN.md#phase-8-proposal).

## Readiness

```sh
curl -i http://127.0.0.1:3000/health
```

GET /health performs SELECT 1 with a three-second response bound. Expect HTTP 200 with status ok and requestId or HTTP 503 with error.code DATABASE_UNAVAILABLE. The X-Request-Id header matches the JSON requestId. Readiness checks connectivity only. It does not validate migration state. Unknown routes return 404.

The app builds middleware in src/app.js. SIGINT and SIGTERM close the listener, prevent new inference admission and wait for HTTP and active inference accounting before disconnecting Prisma. The process exits with status 1 if still running after 25 seconds. Allow at least 30 seconds at the host. A forced exit can leave pending rows and uncertain external charges. Health serves as readiness for this single service. It never contacts providers. Avoid treating database downtime as a reason to restart repeatedly. Logs contain route templates and safe operational metadata. Never send arbitrary errors, messages, request objects or credentials to the logger.

See [design review](DECISIONS.md), [plan](docs/IMPLEMENTATION-PLAN.md) and [AI log](AI-LOG.md).

## Admin API

All admin routes require Authorization with a Bearer admin credential. Missing, malformed or invalid credentials return 401 INVALID_ADMIN_CREDENTIAL. Authentication runs before JSON parsing. Send JSON up to 32 KiB. Invalid bodies, fields, identifiers and pagination return 400 INVALID_REQUEST. Oversized bodies return 413. Database unavailability returns 503. Responses include requestId and use Cache-Control no-store.

| Route | Behavior |
| --- | --- |
| POST /admin/keys | 201. Only name (trimmed, 1–100 characters, no gateway credentials) and requestLimit (integer 1 through MAX_KEY_REQUEST_LIMIT). Save data.apiKey securely now. It cannot be retrieved later. |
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

A limit below consumed usage returns 409 BUDGET_LIMIT_BELOW_USAGE and applies neither field. Changing limits or reactivating with isActive true preserves usage. Revocation blocks subsequent authentication and preserves history. It cannot cancel previously admitted work. Virtual authentication returns 401 INVALID_API_KEY for invalid and inactive keys. Only committed admission consumes budget.

The shared admin credential has broad authority and no individual attribution. Replace a lost virtual key by disabling it and issuing another. Store secrets outside names and logs. Use HTTPS for remote access.

## Protected chat and accounting

Run `npm test -- tests/gateway.test.js` after both migrations for local deterministic verification. The following PowerShell example sends a **real** Google request if executed. Use only with authorization, an active key and a running local server. Supply the virtual secret privately in the shell environment.

```powershell
$auth = "Authorization: Bearer $env:VIRTUAL_API_KEY"
$payload = 'data = "{\"messages\":[{\"role\":\"user\",\"content\":\"Say Hello.\"}],\"maxOutputTokens\":64}"'
@("header = ""$auth""", $payload) | curl.exe -fsS -K - -H "Content-Type: application/json" http://127.0.0.1:3000/v1/chat/completions
Remove-Variable auth
```

POST /v1/chat/completions uses a custom non-streaming contract. Example response with illustrative values

```json
{
  "requestId": "f419cbbb-c432-49dc-bf5a-691db9170887",
  "data": {
    "provider": "gemini", "model": "gemini-3.1-flash-lite",
    "text": "Hello.", "finishReason": "stop",
    "usage": {"inputTokens":8,"outputTokens":2,"thinkingTokens":null,"cachedInputTokens":null,"totalTokens":10},
    "estimatedCost":"0.0000050000","currency":"USD","latencyMs":500
  }
}
```

The server generates the request ID, authenticates the virtual key, validates the body and checks provider configuration before admission. The conditional increment and pending request commit together. A separate pending attempt must commit before Gemini dispatch. No transaction spans network I/O. A short transaction finalizes both records before returning text. The response model is the reported model, possibly null. Response latency measures the provider call. History measures logical elapsed time from Express entry to finalization using createdAt and completedAt, excluding final commit and network delivery.

The 20-second execution deadline starts at Express ingress before authentication. The adapter gets the earlier of that deadline and its 8-second timeout. It skips expired execution. Caller disconnect aborts in-flight fetch where possible. Accounting can finish after the deadline or disconnect. This is not a hard limit on upload or database cleanup. Cancellation and timeouts can still incur charges.

| Failure | HTTP behavior |
| --- | --- |
| Provider timeout or expired deadline | 504 PROVIDER_TIMEOUT or PROVIDER_DEADLINE_EXCEEDED |
| Upstream quota | 503 PROVIDER_RATE_LIMITED |
| Provider authentication, missing configuration or unavailable model | 503 PROVIDER_CONFIG_ERROR |
| Network, other upstream failure | 503 PROVIDER_UNAVAILABLE |
| Blocked response | 422 PROVIDER_SAFETY_BLOCKED |
| Malformed provider response | 502 PROVIDER_INVALID_RESPONSE |
| Attempt creation or finalization failed | 503 ACCOUNTING_UNAVAILABLE |

Failure to persist intent prevents dispatch. The gateway tries to mark the request failed if no attempt exists. A failed finalization transaction withholds generated text and leaves pending records on rollback. A lost commit acknowledgement can mean the write actually succeeded. A pending attempt proves intent only. Never infer dispatch, zero cost or eligibility for automatic replay from it. No automatic refunds or reconciliation worker.

### GET /admin/usage/:keyId

Use the administrative bearer header and key ID from the admin example. In PowerShell, before clearing those variables, run

```powershell
$header | curl.exe -fsS -H '@-' "http://127.0.0.1:3000/admin/usage/$($id)?limit=10"
```

The data envelope contains safe key metadata and remaining allowance, logicalRequests and providerAttempts counts by status, knownTokens, knownEstimatedCost, currency, unknownCostAttempts, incompleteUsageAttempts, history and nextCursor. Token subtotals are integer strings or null when entirely unknown. Missing any of the five counts marks usage incomplete even when an estimate is possible. Known USD cost sums persisted estimates across all outcomes. Zero subtotal plus unknown attempts does not imply zero spend. Individual null costs remain distinct from known zero. Actual billing is separate.

History is newest first with descending request UUID as tie breaker. Use limit (1–50, default 20) and after (previous nextCursor). Each page includes lifetime totals from the same database snapshot and at most two attempts per request. A later page may see newer committed data. Missing keys return 404. Invalid or foreign cursors return 400.

## Gemini integration

Read Google's [key instructions](https://ai.google.dev/gemini-api/docs/api-key). In [AI Studio](https://aistudio.google.com/apikey), select or import an eligible project, create a key and set GEMINI_API_KEY privately in the ignored .env file. Remove any placeholder. Existing process variables take precedence. Confirm [region](https://ai.google.dev/gemini-api/docs/available-regions), [billing tier](https://ai.google.dev/gemini-api/docs/billing) and [project quotas](https://ai.google.dev/gemini-api/docs/rate-limits) before use. Google lists free-tier text generation for this model. The project's actual access and charges require verification. Do not enable paid billing without authorization.

After confirming free access or explicitly approving charges, run `npm run smoke:gemini` once. This CLI sends a fixed greeting request capped at 64 output tokens. It prints a short answer preview and normalized metrics to the private terminal. Avoid redirecting it to application logs. No automatic retry. The automated suite mocks fetch and needs no Google credential.

The adapter sends the supplied conversation, including system instructions, to Google. Avoid sensitive content. Review the applicable provider terms before use. The adapter neither logs nor persists messages or responses. The only inference route is protected chat.

### Internal contract

Pass a strict object with messages and optional maxOutputTokens (default 256, maximum 1024). Supply 1–16 messages, each with role and nonblank text content up to 4000 UTF-16 code units. An optional first system message maps to systemInstruction. Remaining turns alternate user and assistant, beginning and ending with user. Assistant maps to model. HTTP requests must also respect 32 KiB. No tools, media, streaming or arbitrary settings.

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

| Gemini outcome | Code suffix after PROVIDER_ | Fallback candidate |
| --- | --- | --- |
| Network failure or per-call timeout | NETWORK_ERROR, TIMEOUT | Yes, if time remains |
| 429 or 500/502/503/504 | RATE_LIMITED, UNAVAILABLE | Yes, if time remains |
| Invalid key details, 401/403 or 404 | AUTH_ERROR, MODEL_UNAVAILABLE | No |
| Bad request, missing configuration or billing precondition | INVALID_REQUEST, CONFIG_ERROR | No |
| Refusal, unexpected body or other HTTP status | SAFETY_BLOCKED, INVALID_RESPONSE, HTTP_ERROR | No |
| Caller abort or overall timeout | CANCELLED, DEADLINE_EXCEEDED | No |

ProviderError carries sanitized status, timing, usage and cost where known. Never forward exception objects to clients.

## Optional Groq fallback

Leave FALLBACK_ENABLED=false for Gemini alone. To opt in, configure GROQ_API_KEY privately, choose a supported GROQ_MODEL and set FALLBACK_ENABLED=true before starting the server. Startup rejects missing or malformed settings. Configuration validation cannot prove remote authentication, availability or billing tier. Keep credentials out of source control. Run `npm test -- tests/groq.test.js tests/gateway.test.js` for deterministic verification.

Only network failure, per-provider timeout, 429 or HTTP 500/502/503/504 qualify. No retries or third attempt. Local validation, budget, authentication, model and configuration failures, malformed completions, safety refusals, cancellation, deadline exhaustion and accounting failures never qualify. Neither provider nor destination is caller-selectable.

One execution deadline starts at Express ingress. Both calls use the smaller of the per-provider limit and time remaining. The router requires at least 250 ms remaining before the transition and again after commit. This fixed guard avoids starting a second remote call at the deadline. A failed Gemini attempt and pending Groq attempt commit together, leaving the request pending. Rollback stops dispatch with 503 ACCOUNTING_UNAVAILABLE. After commit, NOT_DISPATCHED_CANCELLED or NOT_DISPATCHED_DEADLINE identifies known skipped dispatch with null latency, usage and cost. A cancellation after dispatch cannot establish whether processing or billing stopped. The deadline excludes any additional time required for cleanup and response delivery.

Groq receives the same conversation, including system instructions. Evaluate both vendors' terms before enabling. Timeout can incur duplicate charges. A secondary success returns Groq's actual model, answer, usage, estimatedCost and latency for that attempt alone. Each administrative history item includes knownEstimatedCost and unknownCostAttempts across its attempts. Lifetime totals use persisted amounts. A missing optional count increments incompleteUsageAttempts even when cost is known. Output subtotals combine provider-reported counts with different reasoning semantics. Never add thinking totals to those aggregate output counts.

If both transient calls fail, expect 503 ALL_PROVIDERS_FAILED, except a final timeout or exhausted deadline returns 504. Secondary refusals remain 422, invalid responses 502, and configuration failures 503. Client cancellation stops routing and records cancellation where possible. No fabricated retry interval.

### Groq documentation checked 19 December 2026

[Production models](https://console.groq.com/docs/models) and standard model-card USD per million tokens

| Model | Input | Cached input | Output |
| --- | ---: | ---: | ---: |
| [GPT-OSS 20B](https://console.groq.com/docs/model/openai/gpt-oss-20b) | 0.17 | 0.09 | 0.36 |
| [GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b) | 0.33 | 0.17 | 0.71 |

The [cache guide](https://console.groq.com/docs/prompt-caching) describes a 50% discount. Estimates use the model cards' displayed cached rates, which differ slightly from exact halves. Missing hits receive no discount. [Free plan limits](https://console.groq.com/docs/rate-limits) list both models at 10 requests/minute, 100/day, 8,000 tokens/minute and 200,000/day. Check actual organization limits before use. Rates are list estimates, independent of actual invoices.

[Chat completions](https://console.groq.com/docs/api-reference) uses POST https://api.groq.com/openai/v1/chat/completions with server-side Bearer authorization. [Message roles](https://console.groq.com/docs/text-chat) pass through unchanged. Set stream=false, max_completion_tokens, [low reasoning effort and include_reasoning=false](https://console.groq.com/docs/reasoning). Only assistant content with stop or length is returned. Reject explicit [refusals](https://github.com/groq/groq-python/blob/main/src/groq/types/chat/chat_completion_message.py), unsupported [finish reasons](https://github.com/groq/groq-typescript/blob/main/src/resources/chat/completions.ts) and malformed completions. Free-form refusal text cannot reliably be classified. [HTTP errors](https://console.groq.com/docs/errors) are sanitized.

The [usage contract](https://github.com/groq/groq-typescript/blob/main/src/resources/completions.ts) maps prompt_tokens, completion_tokens and total_tokens directly. prompt_tokens_details.cached_tokens is a subset of input. completion_tokens_details.reasoning_tokens is a subset of completion, so charge completion once. Optional counts stay null if absent. For a mocked 10 input tokens with 4 cached and 5 completion tokens including 3 reasoning, the 20B estimate is (6 × 0.17 + 4 × 0.09 + 5 × 0.36) / 1000000 = USD 0.0000031800. An earlier timed-out Gemini attempt can still have unknown cost.
