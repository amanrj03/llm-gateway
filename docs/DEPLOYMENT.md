# Phase 8 deployment runbook

**20 December 2026 · Deployed and verified without inference.** The [gateway](https://rentok-llm-gateway-xioe.onrender.com/health) runs [bcba295](https://github.com/amanrj03/llm-gateway/commit/bcba295e41d9aa153ea1366e71b6f59d238f948d) from master. Manual deploys are enabled. Later documentation commits do not change the deployed runtime. No real production provider call or evaluator key issuance has been authorized.

### Release evidence

* One Singapore Free Docker service. Build logs confirmed lockfile installs, production-only dependencies and Prisma Client 7.10.1 generation. Runtime logs confirmed Linux, non-root, Node v22.24.0, port 10000 and fallback enabled. Render rejected a custom shutdown delay on Free. The default applies. Forced termination timing and individual image layers were not directly inspected.
* Neon Free PostgreSQL 18 in Singapore, fixed 0.25 CU. The new database had no public tables. TLS 1.3 and certificate validation succeeded. Both migrations applied, schema status was current and migration checksums matched. All application tables were empty before verification. The separate runtime role has SELECT, INSERT and UPDATE on the three application tables. It cannot create schema objects, update migration history or assume the migration owner.
* From the operator machine, opening the runtime connection after Neon reported idle took 1263 ms. Initial Prisma readiness took 938 ms and warm readiness took 99 ms in an earlier sample. Keep the 2000 ms connection budget pending more observations. These samples do not establish a latency guarantee.
* Public readiness returned 200. The temporary key moved from one to two units and was revoked. No valid inference body was sent. The final database check found zero consumed requests, usage rows and provider attempts. No configured secret matches were found in the sampled logs.
* Health probes appeared in logs while compute stayed active. The Neon counters initially reported zero despite activity. Recheck the dashboard after reporting catches up. At 0.25 CU, 400 active hours would use 100 CU-hours. Avoid synthetic keep-alive traffic.

## Account and repository checkpoint

1. Preserve the reviewed master history. The initial push to the empty amanrj03/llm-gateway repository was verified via anonymous Git access at b4209b5. Check the latest remote SHA before deploying. Never force push.
2. Verify [Render Free](https://render.com/docs/free) availability, remaining workspace hours, bandwidth, build minutes and billing safeguards. Authorize GitHub access only to this repository. Confirm free project capacity and usage in [Neon](https://neon.com/docs/introduction/plans). Stop if a paid plan, payment method or automatic charges would be required.
3. Confirm the intended production keys have free access and remaining quotas in [Google AI Studio](https://ai.google.dev/gemini-api/docs/rate-limits) and [Groq Console](https://console.groq.com/docs/rate-limits). Google lists [Gemini 3.1 Flash-Lite text input and output](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) as free on the free tier. Groq lists 10 RPM, 100 RPD, 8K TPM and 200K TPD for GPT-OSS 20B on Free. Actual account limits govern. Use non-sensitive demo prompts. Provider data handling may differ by tier.
4. Estimate USD 0/month only within allowances. Render includes 750 free instance hours per workspace per month and sleeps after 15 idle minutes. Wake-up can take about a minute. Bandwidth overages can be billable. Neon Free lists 100 CU-hours and 1 GB per project, with compute sleep after five idle minutes. Repeated health queries can keep compute awake. Check dashboards before and during evaluation. A lifetime request count cannot guarantee a monetary cap.

## Dedicated database and release

Render can also charge for excess build minutes or suspend Free services with unusually high outbound traffic, including external database and provider traffic. Verify billing protections before the first build.

After approval, select New Project on Neon Free, name it `rentok-gateway-prod`, and choose [AWS Singapore](https://neon.com/docs/introduction/regions) near [Render Singapore](https://render.com/docs/regions). Confirm availability first. Use a fresh production branch and database `rentok_prod`. Do not import local records. Keep the migration owner private. Create a distinct restricted login for runtime with CONNECT to the database, USAGE on the schema and SELECT, INSERT and UPDATE on the three application tables. Check inherited privileges and deny DDL and deletion. Keep the migration URL off Render.

* **Runtime** — Choose Direct in Neon Connect. Use a dedicated runtime role and `sslmode=verify-full` for hostname and CA verification per [Neon TLS guidance](https://neon.com/docs/connect/connect-securely). The installed pg driver sends statement_timeout at session startup. One process already pools up to ten clients. A second [transaction pool](https://neon.com/docs/connect/connection-pooling) helps larger fleets, but session assumptions need retesting. Verify available connection headroom, including temporary deploy overlap.
* **Migrations** — Use the direct endpoint and migration owner in a clean, trusted checkout with no .env. [Prisma CLI guidance](https://www.prisma.io/docs/guides/switch-to-prisma-postgres/from-neon) separates CLI and runtime connections. Here prisma.config.js reads DATABASE_URL for both. Inject the owner URL only into the release environment with NODE_ENV=production. Require encryption and strict server identity verification with the installed migration engine. Confirm support before applying and stop on any certificate error. Never disable verification.
* **Apply once** — Verify the SHA, install the lockfile with `npm ci`, run `npm run db:migrate` (local Prisma migrate deploy), then `npx --no-install prisma migrate status`. Keep output private. Check the two finished migrations 202612190001_foundation and 202612190002_attempt_accounting, checksums, ApiKey, UsageLog and ProviderAttempt, three primary keys, two restrictive foreign keys, seven validated checks, ApiKey_keyHash_key and UsageLog_apiKeyId_createdAt_idx. Confirm empty application tables before creating any production keys. Remove the owner URL from the release environment.
* **Measure** — Verify a TLS connection using the intended hostname and trusted roots. Check session TLS, statement timeout and privileges. Measure initial and warm queries, then after confirmed Neon suspension with probes paused. Test controlled 503 behavior in isolation. Keep the existing 2 s connection and statement bounds, 2.5 s query bound and 3 s readiness bound pending measurements. Record any need for adjustment before changing them.

## Render configuration

Use one Free [web service](https://render.com/docs/web-services) with the approved commit, manual deploys, repository root, [Docker](https://render.com/docs/docker), default Dockerfile command, managed HTTPS and health path /health. Render supplies PORT (default 10000). The app binds 0.0.0.0 in production. [Health checks](https://render.com/docs/health-checks) require a successful response within five seconds. Require HTTP 200 and the expected JSON in manual checks. The documented [SIGTERM shutdown delay](https://render.com/docs/deploys) defaults to 30 seconds, allowing five seconds beyond the gateway's 25-second deadline. Confirm actual behavior in a controlled redeploy.

Set the following in Render. Replace placeholders privately. Keep secrets out of build arguments, screenshots, chat, log exports and Git. Render makes environment settings available as build arguments. Inspect Dockerfile changes before every release. Limit dashboard access.

```dotenv
NODE_ENV=production
LOG_LEVEL=info
DATABASE_URL=<Neon direct TLS runtime URL>
ADMIN_API_KEY=<dedicated production admin secret>
GEMINI_API_KEY=<private Gemini credential>
GEMINI_MODEL=gemini-3.1-flash-lite
GROQ_API_KEY=<private Groq credential>
GROQ_MODEL=openai/gpt-oss-20b
FALLBACK_ENABLED=true
PROVIDER_TIMEOUT_MS=8000
REQUEST_DEADLINE_MS=20000
MAX_KEY_REQUEST_LIMIT=1000
KEY_RATE_LIMIT_REQUESTS=10
KEY_RATE_LIMIT_WINDOW_MS=60000
MAX_CONCURRENT_REQUESTS_PER_KEY=2
MAX_CONCURRENT_INFERENCE_REQUESTS=10
```

## Verification gates

Inspect the listening event in restricted Render logs. Require platform linux, nonRoot true, the intended nodeVersion and fallbackEnabled true. A null nonRoot value means this platform cannot report Unix identity. These fields confirm runtime settings only. A successful fallback requires separate evidence.

1. Inspect remote build and startup logs privately. Match the deployed SHA to the reviewed commit. Verify Node 22.24.0, clean installs, generated Prisma client, non-root execution, production dependencies, restricted build context and credential exclusions. Mark any inaccessible image-layer or runtime checks unverified. Check TLS, readiness, headers, no-store, safe errors and 404.
2. Before inference, reject missing, invalid and wrong-role credentials. Create, list, update and finally revoke a temporary key. Use only invalid chat bodies with valid keys. Verify no budget changes or attempts. Never submit a valid chat body with a valid active key during this stage.
3. After those checks, request separate explicit permission for one logical greeting with 64 output tokens, maximum one real Gemini call and one conditional Groq call. No retries or forced failure. Use a fresh one-unit key. Check response, model, tokens, cost, stored attempts, admin totals and one consumed unit. Confirm exhaustion, revoke in cleanup, then confirm revoked rejection. Preserve usage. Report whether Groq actually ran.
4. Only after deployment approval and verification, issue a separate revocable ten-request evaluator key. Agree on an expiry date and revoke manually then. Share privately with the evaluator and verify repository access. The [README example](../README.md#evaluator-access) spends a unit when run.

## Rollback

Stop traffic by suspending the service if needed. Revoke affected keys with PATCH /admin/keys/:id and isActive false. Rotate exposed provider or admin credentials at their source and in Render, then redeploy. Disable FALLBACK_ENABLED if the secondary configuration fails. Restore the last verified compatible commit and settings, then verify SHA, readiness, auth and logs. On first-deploy failure, keep service offline until a minimal fix passes regression. Inspect failed migrations separately and preserve all accounting evidence. Never reset the database, automatically reverse migrations or replay uncertain inference.
