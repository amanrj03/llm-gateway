# AI-assisted development log

## 19 December 2026 · Phase 0

**Tool and task** — OpenAI Codex (GPT-6). The developer provided the RentOk brief and a phased workflow. Analyze the assignment, evaluate the proposed stack and providers, document options and wait for approval before coding.

**Work** — Codex drafted the implementation plan, decision review and this log. It proposed a buffered Express gateway, hashed opaque keys, atomic PostgreSQL admission, synchronous attempt accounting and bounded Gemini to Groq fallback. The developer supplied the initial stack and design direction. No recommendations have been approved.

**Checks** — Read the complete local assignment and inspected the workspace. Git reported no repository. Node 22.17.1 and npm 10.9.2 were available. PostgreSQL 18 was running and pg_isready reported acceptance on port 5432. Docker configuration access failed and the engine pipe was unavailable. Checked public runtime and provider documentation linked in the plan and decision review. No packages installed, credentials tested, application code written, providers called or application tests run.

**AI error observed** — During research Codex assumed the web tool returned an iterable content property. The tool raised a TypeError. Codex inspected the result, found a string and corrected the extraction. This was an agent tooling error. No developer discovery or correction is claimed.

**Open items** — Record actual developer feedback, an actual override and rationale, a developer-identified AI mistake and how it was caught, personal learning and sources as they occur. Record code verification and results per phase. Human reviews of secret handling, admin access, SQL, concurrency, provider calls and error filtering remain pending.

## 19 December 2026 · Developer review and Phase 1

The developer reviewed the AI-assisted Phase 0 recommendations, approved D1–D4 and conditionally approved D5. They accepted admission charges even after inference failure, synchronous writes and eligible second-vendor disclosure. They refined the Node 24 recommendation by requiring compatibility checks on installed Node 22 first to avoid an unnecessary upgrade. They required configurable deadlines, transactional rollback testing and provider-specific billing verification. These are review refinements. No developer-identified AI error is claimed.

Codex (GPT-6) was asked to implement only the foundation. It initialized Git, pinned JavaScript dependencies, built Express readiness and error handling, added validated environment loading, request IDs, Pino redaction, Prisma schema and SQL migration, tests and setup documentation. The registry default Prisma CLI was a release candidate incompatible with the installed runtime. Stable CLI, adapter and client 7.10.1 worked together. npm audit identified a transitive Effect advisory. Codex pinned 3.22.1 and reran the audit with zero reported vulnerabilities.

The existing service required a password. Codex used the installed PostgreSQL 18 binaries for a project-local loopback cluster with distinct roles and databases. Its initial assumption that initdb accepted a dash as the password file failed with a file-open error. It switched to a private ignored file. No credentials were requested in chat.

Prisma validation and client generation succeeded. Both migrations applied and subsequent deploy checks found none pending. Vitest passed 10/10 tests in two files. A local listener returned 200 with PostgreSQL and 503 against an unreachable port. Missing configuration exited with code 1. A simulated SIGTERM event exercised the shutdown handler. Human review of SQL constraints, environment isolation, logging and error handling is pending. No authentication, budget service, providers, container test or deployment yet.

## 19 December 2026 · Phase 2

The developer approved the Phase 1 report with AI assistance and explicitly kept personal source review open. They requested lifecycle commands, credential separation, one-time disclosure, protected metadata, concurrency-safe limit edits and a ban on public inference before admission control.

Codex (GPT-6) ran npm test before changes (10/10). It added local pg_ctl commands, generated an ignored local administrative secret with npm run admin:generate, and implemented separate bearer middleware, opaque keys, strict validation, bounded UUID pagination and guarded PATCH operations. Small HTTP handlers stayed in the router. No dependencies changed. The first generator draft would append a second entry after the example placeholder. Codex corrected that during review before running the generator.

Verification included npm run db:local:status, npm test (22/22 initially, then 24/24 with a missing-header test and a PostgreSQL lock test), node tmp/phase2-smoke.js (PowerShell curl creation, listing and deactivation with isolated test credentials), and node --env-file=.env tmp/smoke.js (healthy 200, offline 503, missing configuration rejected and shutdown handler completed). Database outage and uniqueness paths in the authentication suite used injected failures. Local stop/start commands were added without interrupting the running cluster. No provider endpoint was added. The developer still needs to review credential generation, timing-safe comparison, digest lookup, metadata projection, guarded edits, logging and secret handling.

## 19 December 2026 · Phase 3

The developer approved the AI-assisted Phase 2 report and requested private Gemini integration only. They required durable accounting before public exposure and a practical configurable budget ceiling before deployment. Personal source review remains pending. The duplicate admin configuration issue was Codex's mistake and correction in Phase 2.

Codex (GPT-6) checked the official Google model, pricing, caching, billing, region, authentication, generateContent, quota and error references linked in README.md. Codex retained stable 3.1 Flash-Lite and the configured deadlines, chose 256 default output tokens, implemented strict text turns, native fetch, thought filtering, normalized errors and exact integer cost calculations. It added a 64-token private smoke CLI and recommended keeping the existing schema. No new dependencies or Express routes.

Codex initially restricted key syntax too narrowly. A private Zod check flagged GEMINI_API_KEY without revealing it. Codex changed the validation to bounded visible ASCII and confirmed local configuration passes. This checks syntax only. Codex also corrected equal per-call and overall timeout classification so an exhausted deadline cannot suggest fallback.

npm test passed 24/24 before changes, 47/47 after initial implementation and 49/49 after two timeout regression cases. Provider fetch was mocked. node --check scripts/smoke-gemini.js passed. A direct CLI invocation with the key explicitly removed exited 1 with PROVIDER_CONFIG_ERROR. No live Google generation was attempted because billing status or explicit charge approval remains outstanding. Human review of credential handling, timeout behavior, safety checks and cost assumptions remains pending.

### 19 December 2026 · Authorized live verification

The developer confirmed free-tier status and authorized one private call. Codex inspected the greeting script and ran `npm.cmd run smoke:gemini` once with the local credential and a 64-token output cap. Exit code 0. Authentication succeeded and the reported model matched the configured `gemini-3.1-flash-lite`. The response contained the requested greeting with terminal punctuation, finish reason `stop` and 1,264 ms adapter latency. Usage was 8 input, 2 candidate output and 10 total tokens. Thinking and cache counts were unreported (null). The USD 0.0000050000 list-price estimate matched the configured rates. No invoice was checked, no retry occurred and no credentials were displayed. Phase 4 remains unapproved.

## 19 December 2026 · Phase 4

The developer approved the Phase 3 reports with AI assistance, retaining Gemini and the timeout settings. They authorized atomic request admission and real PostgreSQL tests only. Personal source review remains pending. Historical pricing and token breakdown fields are reserved for Phase 5 evaluation.

Codex (GPT-6) verified the existing request ID generator and separate live smoke record. It implemented a tagged conditional UPDATE with explicit timestamp maintenance and a pending UsageLog insert in one Prisma Read Committed transaction. The diagnostic lookup cannot grant admission. Codex wrote an isolated Express harness with provider spies, two database clients and PostgreSQL blocker observation. It strengthened a validation fixture by pairing a forbidden requestId with otherwise valid messages, so empty messages could not explain rejection.

Baseline npm test passed 49/49. The initial focused suite passed 14/14. After adding a Pino field check, npm test -- tests/budget.test.js passed 15/15 three consecutive times. The combined npm test passed 64/64. Real local PostgreSQL admitted 1/10 and 5/20, rolled back a duplicate pending ID, serialized administrative races in both orders and isolated independent keys. An unreachable local port prevented dispatch. A provider spy on another database connection saw committed usage before simulating failure. No live provider calls, migrations or public inference endpoints. Review pending for the SQL, transaction boundaries, failure classification and test synchronization.

## 19 December 2026 · Phase 5

The developer reviewed and approved the Phase 4 report with AI assistance, approved the four nullable attempt fields and fail-closed accounting, and withheld authorization for live gateway inference. Their personal source review remains pending.

Codex (GPT-6) inspected the existing schema, provider contract, project databases and tracked files. Both isolated databases had zero attempts before migration. Codex retained configured and actual model IDs, added checked token counts and JSONB pricing snapshots, and derived logical latency from ingress and completion timestamps. It implemented protected chat, shared JSON parsing, pending attempts before dispatch, atomic finalization and authenticated spend/history. It selected Repeatable Read for consistent administrative summaries and retained existing indexes. No new dependency or Groq integration.

Baseline npm test passed 64/64. Prisma format, npm run db:validate and db:generate succeeded. npm run db:migrate:test and db:migrate applied 202612190002_attempt_accounting and subsequently reported no pending migrations. The first 13 focused gateway tests passed before server wiring. Added deadline, cancellation, recovery failure, count constraints and actual HTTP disconnect checks. npm test -- tests/gateway.test.js passed 18/18 and npm test passed 82/82 in seven files. Tests used real rentok_test, mocked fetch and injected Prisma write failures. Ten HTTP calls admitted one, issued one fetch and rejected nine. A synthetic two-attempt history verified aggregation without executing fallback. A first documentation patch missed a changed plan sentence and was reapplied against current text.

No live provider request was sent. The prior authorized adapter test remains separate. Review request validation, secret handling, attempt ordering, failure recovery, aggregate SQL, snapshot rates, disconnect behavior and exposure of the new route before deployment.

### 19 December 2026 · Phase 5 live gateway check

The developer approved the Phase 5 report and its 82 deterministic tests, with personal source review pending. They separately authorized one private Gemini call through the gateway. Codex (GPT-6) used an ignored local harness with the actual server on loopback, rentok_dev and a one-call outbound guard. Phase 3 tested the adapter directly. The automated gateway suite used mocked provider HTTP.

Readiness returned 200. Codex created a one-unit key and submitted one harmless greeting capped at 64 output tokens. Gemini and POST /v1/chat/completions returned 200. Request 9317b80a-dce6-4d89-b608-54eaa7591f8b produced the expected greeting with finish reason stop. Configured and reported models matched gemini-3.1-flash-lite. Provider latency was 702 ms and the logical record spanned 735 ms. Response, stored attempt and admin history agreed on 8 input, 2 output and 10 total tokens. Thinking and cached counts were unreported. The independent USD estimate of 0.0000050000 matched the response, persisted amount and admin subtotal.

The exhausted key received 429 BUDGET_EXHAUSTED. Cleanup revoked the key, then the same valid payload received 401 INVALID_API_KEY. Neither rejection reached provider fetch. One outbound attempt and one real call occurred, with no retries. Final checks confirmed an inactive key, one consumed unit, one retained logical request and one attempt. Both records succeeded. Captured application logs contained none of the tested secrets, prompt or response text. No invoice check, deployment or Phase 6 work was performed.

## 19 December 2026 · Phase 6

The developer approved the Phase 5 reports with AI assistance and authorized deterministic implementation of opt-in bounded fallback. They required a shared deadline, one admission, at most two provider attempts, fail-closed accounting and no real calls. Personal review remains pending.

Codex (GPT-6) checked the official Groq production model cards, API reference, chat roles, reasoning, caching, rates, free-plan limits, errors and response schemas linked in README.md. It selected GPT-OSS 20B by default with low reasoning effort. The model-specific cached prices differ slightly from exact halves under the generic cache guide. Codex used the displayed model rates for estimates and documented the discrepancy. Account access and billing were unverified during implementation.

Codex shared the native fetch deadline logic, added Groq validation and normalization, reused the explicit transient allowlist and added a fixed 250 ms dispatch threshold. It implemented the transactional handoff, cancellation markers, serving-only response cost and per-request admin subtotals. No schema, dependency or local environment changes. README now includes the actual Phase 5 live results.

During review Codex found that the first test targeting post-commit cancellation actually triggered inside the insert callback. It changed the test to await the real transaction commit before cancelling. It also narrowed transport classification so unexpected exceptions do not trigger fallback. No developer discovery or independent review is claimed.

npm test passed 82/82 before changes and again after initial routing. npm test -- tests/groq.test.js passed 15/15. npm test -- tests/gateway.test.js passed 34/34 after the timing correction. The combined npm test passed 113/113. Real rentok_test transactions and mocked fetch covered overlap, rejection, timeout, cancellation, safe failures, privacy and accounting rollback. Ten concurrent calls with one unit caused one mocked Gemini attempt and one mocked Groq attempt. Local settings passed syntax checks with fallback disabled. No real provider calls occurred during automated testing.

## 19 December 2026 · Phase 6 private fallback check

After AI-assisted review the developer approved the implementation report, confirmed the Groq Free Plan and authorized one real Groq completion. Independent source review remains pending. Phase 3 used Gemini directly and Phase 5 used the protected Gemini gateway. This run used a synthetic primary failure and one real Groq request.

Codex started the gateway on loopback with process-only fallback, verified HTTP 200 health and rentok_dev connectivity, and created a one-unit key. The private harness intercepted Gemini with HTTP 429 and verified committed PROVIDER_RATE_LIMITED and pending Groq rows through another connection before dispatch. No Gemini traffic or retry occurred.

Groq authenticated and returned HTTP 200. Configured and returned model openai/gpt-oss-20b matched. Low reasoning effort, separate reasoning disabled, 64-token cap. Visible text matched the gateway response with finish reason stop. Groq took 1,000 ms and the logical interval was 1,040 ms. Input 78 plus completion 17 equaled 95 total, including 7 reasoning tokens. Cache count stayed null. The independent USD 0.0000193800 estimate matched the successful attempt, response and admin subtotals. The synthetic attempt retained null usage, cost and snapshot. Billing was not measured.

Exhaustion returned 429. Cleanup revoked the key and a final call returned 401. Neither reached a provider. One consumed unit, one successful logical row and both attempts remained. Captured application logs contained no tested credentials, prompt or reply. The listener closed and .env matched its original bytes. Phase 7 awaits approval.

## 19 December 2026 · Phase 7 security and readiness

The developer approved Phase 6 after AI-assisted review and authorized local Phase 7 hardening and mocked testing. Independent review remains open. Codex (GPT-6) implemented the proposed limit defaults, bounded fixed windows, one shared chat pre-authentication ceiling without IP tracking, synchronous key and instance permits, HTTP limits and headers, production startup checks, bounded shutdown, a non-root Dockerfile, tests and review documentation. These implementation choices were agent-selected within the approved scope. No new dependency, migration, provider call, deployment, push or persistent environment edit.

Review covered key generation, hash-only lookup with a display prefix, fixed-length admin digest comparison, parameterized tagged SQL, guarded budget edits, pending intent, fallback eligibility, accounting transactions, error normalization, Pino metadata and list-price assumptions. Older budgets remain unchanged. A shared pre-authentication window can deny valid traffic. Process-local guards reset on restart. The prior ten-second shutdown bound was shorter than the default execution deadline. The new 25-second bound also tracks inference after disconnect. Forced interruption can still leave pending usage.

The initial npm test passed 113/113. Codex set per-key capacity to ten only in the two existing ten-way PostgreSQL race fixtures to keep all original budget assertions. New tests exercise the default two-slot limit. The first expanded gateway run passed 41/42. Codex incorrectly expected HTTP 500 for an arbitrary fetch rejection. Inspection showed postJson maps it to PROVIDER_INVALID_RESPONSE (502). Codex corrected that expectation and separately injected an unexpected admission failure to verify 500 and rollback. The full suite passed 129/129, then 130/130 after a deadline recovery test. Both final runs used real rentok_test and mocked fetch, via npm test on installed Node 22.17.1 and the Vitest CLI on a checksum-verified workspace-only Node 22.24.0.

The first session count included a background process without a database. Codex checked for database-bound clients and project processes before npm run db:local:status, db:local:stop, db:local:start and another status check on port 55432. Both development requests and three attempts retained matching ordered row checksums. Both databases matched the two migration file checksums with seven validated check constraints each. Neither database had oversized keys.

npm ls --depth=0 and npm ls effect confirmed the pinned stack and effect 3.22.1 override. npm audit --omit=dev and npm audit each reported zero vulnerabilities. Gitleaks and TruffleHog were unavailable on PATH. A local script checked Git commit messages, unique historical blobs across refs and reflogs, tracked files and staged diffs against configured secret values and common key, private-key and database URL patterns. No matches. This cannot exclude unknown formats or credentials outside the scan. git diff --cached --check was used before commits.

docker version could not reach the Docker Desktop Linux engine. Codex separately rehearsed npm ci --ignore-scripts, npm run db:generate, npm ci --omit=dev --ignore-scripts and production imports in an ignored Windows directory. The image and container startup remain unverified. Automatic approval review temporarily reached a usage limit before the container commit. Work resumed after developer direction and successful review. Codex compared official Node, Render, Neon and Railway documentation linked in the README and plan. No account or paid resource was created. Phase 8 requires approval.

## 20 December 2026 · Phase 8 approval checkpoint

An offline schema check with synthetic secrets confirmed the runbook variables plus Render PORT match .env.example. The installed pg client parsed verify-full with TLS enabled and certificate checks active. This did not connect to Neon or verify a handshake.

The developer approved the Phase 7 report after AI-assisted review and selected GitHub, one Render Docker web service and Neon. Independent review remains pending. Codex (GPT-6) checked git status, git log, git fsck --full, git remote, tracked files, exclusions and example placeholders. No remote was configured. The repeated local pattern and credential scan found no matches across the original 21 commits and 129 unique blobs. npm test passed 130/130 with real local PostgreSQL and mocked HTTP. docker version again could not connect to the Linux engine.

Codex checked official Render, Neon, Prisma, Node and provider documentation, inspected pg session settings, proposed direct Neon connections for the bounded runtime pool and separate release owner, and retained the existing timeouts pending measurement. It generated fresh production admin material and verified current-user encrypted storage outside tracked files. No credential was uploaded. The deployment runbook records the approval gates, cost risks, checks and rollback plan. No account eligibility could be confirmed through connected deployment tools. No push, provisioning, production migration, remote build, evaluator key or provider traffic occurred. There is no deployment failure or production result to report yet.

## 20 December 2026 · Approved publication

The developer confirmed their independent review, selected public amanrj03/llm-gateway on master and authorized the push and free Singapore deployment. They confirmed Free plan availability and withheld live inference and evaluator key issuance. Codex (GPT-6) checked the empty remote and push permission. The GitHub REST metadata request returned 403. Anonymous git ls-remote worked and confirmed remote HEAD and master at b4209b5 after publication. All 22 commits were preserved. The pre-push credential scan found no matches in 135 historical blobs. npm test passed 130/130 before publication.

Docker Desktop's Linux engine remained unavailable. Codex added platform, Node version, non-root status and fallback toggle to the restricted listening log for remote runtime verification. A loopback test using disposable credentials and blocked provider fetches returned HTTP 200 on /health and closed cleanly. Windows reported nonRoot null as expected. npm test passed 130/130 again. These checks do not establish Linux runtime behavior. Render and Neon require authenticated management connections before provisioning. No production migration, remote build, real provider request or evaluator key creation occurred.

## 20 December 2026 · Production deployment without inference

The developer connected both accounts. Workspace actions were unavailable in this session, so Codex used the official Neon and Render CLIs in an ignored directory with browser authorization. The first Render CLI download was interrupted. The replacement matched the published checksum. The first Neon hostname check expected a shorter hostname. Codex verified the regional endpoint and pinned its exact host before connecting.

Codex provisioned a fresh 0.25 CU Neon Free project in Singapore. A verified TLS 1.3 connection confirmed zero public tables. npm run db:migrate applied both migrations. Prisma migrate status, checksums, indexes, constraints and empty application tables passed. A separate restricted runtime role passed permission checks. After confirmed suspension a new verified connection took 1263 ms. No timeout adjustment.

An initial Render API submission failed JSON validation due to environment array serialization. Codex rebuilt the array explicitly and removed an order-dependent validation assumption. Render rejected a custom shutdown delay on Free. Codex retained the default after checking no duplicate service existed. One Singapore Free Docker service deployed bcba295 in about 75 seconds. Logs confirmed clean dependency installation, Prisma generation, Linux Node 22.24.0, non-root execution and fallback enabled.

HTTPS readiness, security headers, generated IDs, credential separation, invalid inputs, key creation, listing, update, ceiling enforcement, admin usage and revocation passed. The temporary key is inactive with no usage or attempts. No valid inference request was made. A sample of Render logs contained 24 health lines and no matching configured credentials or bearer patterns. Neon still reported zero compute seconds despite activity, so actual consumption needs a later dashboard check. No live production fallback, billing reconciliation, evaluator credential or Phase 9 work.
