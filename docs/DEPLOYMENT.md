# Deployment and Operations

## Current production deployment

Before the final documentation publication on 20 December 2026, [GitHub master](https://github.com/amanrj03/llm-gateway) pointed to `d4066c8`. Render reported the live Docker release as [bcba295e41d9aa153ea1366e71b6f59d238f948d](https://github.com/amanrj03/llm-gateway/commit/bcba295e41d9aa153ea1366e71b6f59d238f948d). The intervening commit changed documentation only. The HTTPS origin is `https://rentok-llm-gateway-xioe.onrender.com`. Use [GET /health](https://rentok-llm-gateway-xioe.onrender.com/health) for readiness.

## Release evidence

| Check | Observation |
| --- | --- |
| Packaging | The local Docker Desktop Linux engine was unavailable. A Windows dependency rehearsal checked installation and imports. Render performed the actual remote Docker build in about 75 seconds, including lockfile installs, production-only dependencies and Prisma Client 7.10.1 generation. |
| Runtime | Startup metadata showed Linux, Node v22.24.0, non-root execution, port 10000 and fallback enabled. Individual image layers and host-enforced shutdown timing were not inspected. Render rejected a custom Free shutdown delay, so the service retained the default. |
| Database | Fresh Neon PostgreSQL 18 in Singapore began without public tables. TLS 1.3 and certificate validation passed. Both migrations applied and the initial application tables were empty. Subsequent read-only inspection confirmed two finished migrations with matching file checksums and seven validated checks. |
| Timing | One operator-side connection after confirmed idle took 1,263 ms. Earlier initial and warm Prisma probes took 938 ms and 99 ms. These observations do not establish a latency distribution. No timeout was changed. |
| Public release checks | HTTPS readiness returned 200. Security headers, generated IDs, role separation, invalid input, key creation, list, update, cap enforcement, usage and revocation passed. The temporary key was disabled with zero usage. No valid chat was sent during those checks. |
| Subsequent inspection | A later health probe returned a Render 502. A follow-up returned 200 with `status: ok` and a request ID. The cause of the first response was not established. |

**Earlier production activity.** A read-only database check later found one successful logical request and one successful `gemini-3.1-flash-lite` attempt. The attempt recorded 8 input, 2 output and 10 total tokens, missing cache and thinking counts, a pricing snapshot, USD 0.0000050000 estimated and 1,112 ms latency. The matching application log shows server-side HTTP 200. The caller, HTTP status received by the client, generated text and actual invoice were not independently established. The developer did not initiate that request. No production Groq attempt was found. The original one-unit key was revoked with explicit confirmation. Its history was unchanged.

**Controlled production check, 20 December 2026.** After free quota confirmation, the HTTPS client received HTTP 200 and a visible greeting with finish reason `stop`. One logical request and one Gemini attempt succeeded. Both configured and reported models were `gemini-3.1-flash-lite`. Provider latency was 2,315 ms. No retry or Groq call occurred.

The response, database and admin report agreed on 4 input and 9 output tokens (13 total). Thinking and cache counts were absent. The standard-text snapshot priced uncached input at USD 0.250, cached input at 0.025 and output at 1.500 per million. With missing cache priced as ordinary input and totals reconciled, (4 × 0.250 + 9 × 1.500) / 1,000,000 = USD 0.0000145000 estimated. The report counted one incomplete measurement and zero unknown costs. Actual billing was not checked.

One of one units was consumed. Valid follow-ups returned 429 `BUDGET_EXHAUSTED`, then 401 `INVALID_API_KEY` after revocation. Logs and unchanged history showed no extra dispatch. HTTPS readiness returned 200 with the expected safety headers. Production fallback remains untested.

**Evaluator access.** A separate active virtual key was issued for private delivery. Administrative metadata showed 10 of 10 units available and no history. Arrange revocation after evaluation.

## Hosting architecture

One Singapore Render Free web service terminates public HTTPS and runs the [Dockerfile](../Dockerfile) from the repository root. The Node listener binds `0.0.0.0` on the platform port. The service connects directly to Neon Free in the same region. A single pg pool allows up to ten clients. Direct sessions support the configured statement timeout. Recheck session behavior and connection headroom before introducing a pooler or overlapping replicas.

## Environment configuration

These are the release settings and secret placeholders. Use private runtime configuration. Never copy production values into Git, build arguments, screenshots or issue reports. The [development template](../.env.example) defaults fallback to false. The release enables it.

```dotenv
NODE_ENV=production
PORT=10000
LOG_LEVEL=info
DATABASE_URL=<verified TLS runtime connection>
ADMIN_API_KEY=<dedicated admin bearer>
GEMINI_API_KEY=<private Google credential>
GEMINI_MODEL=gemini-3.1-flash-lite
FALLBACK_ENABLED=true
GROQ_API_KEY=<private Groq credential>
GROQ_MODEL=openai/gpt-oss-20b
PROVIDER_TIMEOUT_MS=8000
REQUEST_DEADLINE_MS=20000
MAX_KEY_REQUEST_LIMIT=1000
KEY_RATE_LIMIT_REQUESTS=10
KEY_RATE_LIMIT_WINDOW_MS=60000
MAX_CONCURRENT_REQUESTS_PER_KEY=2
MAX_CONCURRENT_INFERENCE_REQUESTS=10
```

Let Render supply PORT. Use an independently generated admin secret with the format required by [server validation](../src/config/env.js). Never use the development generator against production. A shared chat gate of 100 requests per second precedes authentication. The keyed rate limit precedes slot checks and budget admission. The 20-second execution deadline starts at HTTP ingress. Cleanup and delivery may take longer.

## Database migration procedure

For future releases, verify the target and reviewed revision in a clean checkout. Use a direct connection and dedicated migration owner only in a trusted release context. Both Prisma CLI and runtime read `DATABASE_URL` in their own environments. Require verified TLS and stop on certificate or hostname errors. Use `sslmode=verify-full` for the runtime and verify the migration engine's certificate checks separately.

```bash
npm ci
npm run db:validate
npm run db:generate
npm run db:migrate
npx --no-install prisma migrate status
```

Apply migrations once per target. Compare finished checksums with [foundation](../prisma/migrations/202612190001_foundation/migration.sql) and [attempt accounting](../prisma/migrations/202612190002_attempt_accounting/migration.sql). Check three primary keys, two restrictive foreign keys, seven checks, digest uniqueness and the key/time index. For a fresh environment confirm empty application tables. Never import developer data or reset an existing database. Remove owner credentials from the release context.

## Runtime database privileges

Grant database CONNECT, public schema USAGE and SELECT, INSERT and UPDATE on the three application tables to the runtime login. Keep ownership separate. Verify the effective role lacks DELETE, schema creation, migration history updates and membership in the owner role. See [verified privileges](SECURITY-REVIEW.md#production-database-privileges).

## Fresh deployment procedure

1. Confirm permission, plan capacity and spending safeguards. Select the reviewed Git revision, scoped repository access and one region for both services. Confirm free provider access separately.
2. Provision a fresh database, follow the migration procedure and test the restricted runtime role. Verify TLS and measure warm and idle-start connectivity.
3. Configure one Render Docker service, manual deployments, the repository root, default Docker command, private runtime settings and `/health`. Review [.dockerignore](../.dockerignore) before remote builds.
4. Compare build and startup evidence with the intended revision. Watch the pool's 2-second connection and statement bounds, 2.5-second query bound and 3-second readiness timeout. Measure before tuning.

## Verification procedure

Check health over HTTPS first. Confirm safe errors, headers and wrong-role rejection. In an authorized verification window, use a temporary restricted key, invalid chat input only, and revoke in cleanup. Check that no usage was admitted. Never rely on readiness as evidence of provider access.

Only after separate authorization, a controlled live check can use one harmless 64-token greeting, one Gemini call and at most one conditional Groq call, without retries. Compare client response, model, measurements, calculation, debit, attempts and admin totals. Preserve evidence, verify exhaustion, revoke the test key and confirm 401. Issue a separate ten-request evaluator key only when authorized, deliver privately and agree on manual revocation.

## Pricing and provider contracts

The [rate table](../src/config/pricing.js) records standard text prices reviewed on 19 December 2026, in USD per million tokens. Verify current prices, account access and model lifecycle before future releases.

| Model | Input | Cached input | Output |
| --- | ---: | ---: | ---: |
| [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/pricing) | 0.250 | 0.025 | 1.500 |
| [Groq GPT-OSS 20B](https://console.groq.com/docs/model/openai/gpt-oss-20b) | 0.170 | 0.090 | 0.360 |
| [Groq GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b) | 0.330 | 0.170 | 0.710 |

[Gemini generateContent](https://ai.google.dev/api/generate-content) receives a separate system instruction, turns mapped to user/model and an API key in a header. Visible STOP and MAX_TOKENS map to stop and length. Candidate output excludes separate thought tokens. If thought counts are missing, a reconciling total is needed to infer no extra output. Tool usage prevents this text estimate.

[Groq chat](https://console.groq.com/docs/api-reference) uses server-side bearer auth, unchanged roles, non-streaming output, low reasoning effort and hidden reasoning. Reasoning is included in completion. The estimator uses model-card rates rather than calculating half-price from the [general cache guide](https://console.groq.com/docs/prompt-caching).

The [estimator](../src/lib/token-cost.js) prices ordinary input, cached input and generated units using integer nanodollars. Cache hits are a subset of input. Missing cache counts receive no discount. For a Gemini fixture with 1,000 input including 200 cached, 100 output and 50 thoughts, the estimate is (800 × 0.25 + 200 × 0.025 + 150 × 1.50) / 1,000,000 = USD 0.0004300000. A Groq 20B fixture with 10 input including 4 cached and 5 completion including 3 reasoning gives USD 0.0000031800. Missing essential data, unknown prices or inconsistent totals yield null. Stored prices do not reflect free-tier adjustments or invoices.

## Operational limitations and free-tier risks

At release planning, [Render Free](https://render.com/docs/free) listed 750 workspace instance hours per month and sleep after 15 idle minutes. [Neon Free](https://neon.com/docs/introduction/plans) listed 100 CU-hours and 1 GB per project. At the recorded 0.25 CU, 400 active hours would consume 100 CU-hours. Health queries can keep compute awake. Initial counters lagged observed activity. Monitor actual usage, bandwidth, build minutes, storage and provider quotas. Avoid artificial keep-alives and do not assume zero cost.

Check [Google quotas](https://ai.google.dev/gemini-api/docs/rate-limits) and [Groq limits](https://console.groq.com/docs/rate-limits) against the actual accounts. A timeout can leave billable work at either provider. Confirm that both vendors' data policies are acceptable before enabling fallback. One local semaphore cannot enforce fleet-wide traffic limits.

## Credential rotation

Disable a compromised virtual key with an authenticated PATCH setting `isActive` to false. A new key has a fresh allowance, so review the intended limit before replacement. Rotate exposed provider or admin credentials at their source and update the restricted service settings. Coordinate database rotation with pool reconnection. Verify rejection of old access and preserve audit records.

## Rollback procedure

For an authorized rollback, contain traffic, preserve records and identify the last release compatible with the current schema. Disable fallback if the alternate configuration is the issue. Restore the compatible application and settings, then recheck the revision, health, authentication and logs. Investigate failed migrations independently. Do not reset storage, automatically reverse migrations or replay uncertain calls. Test the 25-second application drain against the host's actual shutdown grace in a controlled release.
