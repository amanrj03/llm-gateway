# RentOk gateway implementation plan

Phase 6 · 19 December 2026 · Bounded fallback passed automated tests and a separate private live Groq check. Phase 7 awaits approval.

The 82-test baseline passed. All 113 deterministic tests passed after adding 15 Groq and 16 routing cases. With fallback enabled, a ten-call HTTP race with one unit produced one success and nine budget rejections, one mocked Gemini call and one mocked Groq call. The two existing migrations were sufficient.

The developer approved implementation of D1–D5 after AI-assisted review. See [decisions](../DECISIONS.md). All six routes are mounted by the server. Automated tests use mocked Gemini and Groq HTTP and real PostgreSQL. Local fallback remains disabled. One private process enabled fallback temporarily. Public deployment and independent source review remain pending.

Phase 3 retained all 24 tests and added 25 deterministic provider and pricing cases. All 49 passed. After developer confirmation of free-tier status, one private 64-token-capped call authenticated successfully with the configured and reported model gemini-3.1-flash-lite. The greeting completed normally (stop) in 1,264 ms. Usage was 8 input, 2 output and 10 total tokens. Thinking and cached counts were unreported. The USD 0.0000050000 list-price estimate reconciled. No retries. Personal security review remains open. The full local database stop/restart cycle remains untested.

Phase 4 implemented atomic admission. Phase 5 added nullable usage details and pricing snapshots on both isolated databases, committed intent before dispatch, atomic terminal updates, protected chat and authenticated history. A synthetic second attempt verifies aggregation only.

Separate live verification passed through the local gateway. Health and chat returned 200. One real gemini-3.1-flash-lite call finished normally in 702 ms under a 64-token cap. One unit was consumed, with one successful logical request and one successful attempt retained. The 8 input and 2 output tokens reconciled to 10 total. Thinking and cached counts stayed null. The stored snapshot and admin report agreed with the independent USD 0.0000050000 estimate. Exhaustion returned 429, cleanup revoked the key and revoked access returned 401. No further provider calls occurred. Public deployment and independent source review remain pending.

Before deployment add a configurable practical maximum to requestLimit creation and updates, update Node to a patched 22 LTS release and retest. A large quota permits an immediate burst that can exhaust provider capacity and database connections. Review a host rate limit plus small per-key and process-wide in-flight limits before admission. Local limits multiply across replicas. No distributed limiter or queue has been added.

## Assignment boundary

The local RentOk brief asks for a small deployed HTTP gateway in one weekend, about 10–14 focused hours. Reply to the original email within two days of receipt. Confirm the receipt time before scheduling deployment. The reviewers assess backend correctness, system design, first-principles reasoning, production readiness, resilience, research, learning and control of AI-generated work. Be ready to defend every component.

| Official requirement | Evidence planned for this project |
| --- | --- |
| Proxy real inference | A valid key gets real text and a request ID from a deployed non-streaming call. Explain the response mode. Ollama is allowed if hosted access fails. |
| Issue virtual keys | Creation reveals the secret once. Missing, wrong and revoked keys cannot invoke providers. Admin permissions are separate. Inspect responses, logs and Git for leaks. |
| Enforce a per-key cap | On isolated real PostgreSQL, race ten valid calls for one remaining unit. Expect one admission, nine 429s, one increment, one logical record and one router call. Invalid calls consume nothing. |
| Persist and query spend | After restart, reconcile key, model, timestamp, input/output counts and estimated cost against fixtures. Include both attempts and report missing data separately. |
| Handle provider failure | Simulate timeout, throttling, refusal, configuration error and double failure. Assert attempt counts, deadlines, persisted outcomes and sanitized errors. |
| Deploy securely | Migrate a fresh database, start with injected configuration, verify public health, authenticated chat, unauthorized rejection and exhaustion with reproducible curl examples. |

The brief leaves stack, host, schema, budget unit, cost estimation, logging, caching and failure policy open. Tests are discretionary there and required by the developer here. A second provider, Docker and key management routes are also project choices. No conflicting mandates identified.

Skip polished UI, complex tenancy and fine-tuning. Defer caching, queues, extra infrastructure and full OpenAI compatibility to protect the time budget. Only after the core works, consider at most one of local classification routing, cheap vs capable routing, or semantic caching with measured savings. Recommend none.

Submit the deployed URL and working example, shared or public source, DECISIONS.md (highest priority) and AI-LOG.md. A walkthrough of up to five minutes is recommended. If incomplete, identify the working subset, omissions and reasons. Disclose any boilerplate. Keep the assignment local. Confirm remote and approval before pushing.

## Proposed service

One Node.js LTS process, JavaScript ES modules only. Express routes delegate to focused services. Separate app construction from listening and shutdown. Zod validates environment and inputs. Pino records request IDs, route templates, status, timings and safe identifiers. Prisma handles PostgreSQL persistence and migrations. Native crypto and fetch cover keys and provider calls. Vitest and Supertest exercise the app with fake providers and a dedicated real database. Docker packages deployment. Verify dependency engines, Prisma JavaScript configuration and migration workflow before installing. Avoid extra packages unless needed.

### HTTP contract for review

| Route | Proposed behavior |
| --- | --- |
| GET /health | Public minimal readiness, bounded database check, 200 or 503. No provider calls. |
| POST /admin/keys | Separate admin bearer required on all admin routes. Accept name and positive integer requestLimit. Return 201 with ID, metadata and one-time secret. |
| GET /admin/keys | Bounded list of IDs, names, display prefixes, status and budget counts. Omit secrets and hashes. |
| PATCH /admin/keys/:id | Change isActive or requestLimit. Reject limits below consumption, preserve usedRequests. Revocation disables future admissions until explicitly reactivated. |
| GET /admin/usage/:keyId | Lifetime admitted, successful, failed and pending counts, known input/output totals, known estimated USD as a decimal string, unknown-cost attempts, incomplete requests and remaining units. Sum attempts separately to avoid counting fallback twice as admission. |
| POST /v1/chat/completions | Virtual bearer. Accept only messages with user/assistant roles and text. Return 200 with requestId, provider, model, text and nullable usage for the serving attempt. |

Example input `{"messages":[{"role":"user","content":"Explain REST."}]}`. Start with 32 KiB JSON, 1–16 messages including an optional leading system instruction and alternating turns starting and ending with user, 4,000 characters per message, 256 output tokens by default and 1,024 maximum. No caller-selected destinations, tools or model overrides. Every response carries a request ID. Errors include a stable code and safe message. Use 400 for invalid input, 413 for oversized bodies, 401 for invalid or disabled credentials, 404 for missing admin resources, 429 for exhaustion, 422 for explicit refusals, 503 for unavailable dependencies and 500 for unexpected failures.

### Relational model for review

| Table | Columns and invariants |
| --- | --- |
| ApiKey | UUID id, name, unique keyHash, display keyPrefix, requestLimit, usedRequests default 0, isActive, createdAt, updatedAt. Check 0 ≤ usedRequests ≤ requestLimit and requestLimit > 0. |
| UsageLog | UUID requestId as primary key, apiKeyId FK, status pending/succeeded/failed, createdAt and nullable completedAt. Index (apiKeyId, createdAt). Derive elapsed time from timestamps. |
| ProviderAttempt | Composite primary key (requestId FK, attemptNumber 1 or 2), provider, configuredModel, nullable actualModel, status pending/succeeded/failed, createdAt, nullable latencyMs, errorCode, inputTokens, outputTokens, thinkingTokens, cachedInputTokens, totalTokens, pricingSnapshot JSONB and estimatedCost numeric(20,10), currency USD. Check nonnegative known values. |

Use timezone-aware timestamps, constrained statuses and restricted deletion. Total spend is the sum of known attempt estimates across all outcomes. Unknown amounts must remain visible even when the known subtotal is zero.

## Sequence and time budget

Each phase ends with verification, a report and developer review. Estimates include incremental documentation and tests. External waiting time is excluded.

| Phase | Hours | Exit condition |
| --- | ---: | --- |
| 0 Analysis | 1 | Review plan and decisions |
| 1 Foundation | 1.5 | Initialize Git and ignores first, verify packages, migrate, boot and test readiness |
| 2 Keys | 1 | Verify admin isolation, creation, listing, edits, authentication and redaction |
| 3 Gemini | 1.25 | Verify adapter fixtures and private real smoke test when authorized. Keep unbudgeted path private |
| 4 Admission | 1.25 | Prove atomicity and rollback with real PostgreSQL |
| 5 Accounting | 1.5 | Verify decimal arithmetic, missing metadata, aggregates and interrupted writes |
| 6 Groq and resilience | 1.25 | Verify second adapter, refusal rules, timeout and fallback matrix |
| 7 Review | 1.5 | Run suite, inspect sensitive paths with developer and check real provider calls |
| 8 Deployment | 1.5 | Compare current hosting costs, sleep, secrets and DB connectivity. Obtain approval, verify Docker, migrations and public curl checks |
| 9 Handoff | 1.25 | Verify README, decisions, AI record, file-linked learning guide, interview and demo script, submission checklist |
| 10 Stretch | 0 | Deferred |

Total 13 hours. If time slips, reconsider fallback complexity with developer approval before cutting verification. Skip Swagger and UI first.

## Current dependencies

Git initialized locally. Node 22.17.1 retained and pinned dependencies verified with strict engine checks. Consider a patched Node 22 before launch. Both isolated PostgreSQL 18 databases migrated. Ten foundation tests passed. HTTP smoke checks covered readiness, database outage, missing configuration and shutdown. Docker verification remains deferred. Groq access, provider quotas, actual billing, hosting, deployment permissions and repository destination remain open.

Phase 6 commits failed primary and pending fallback together before a second dispatch. Only transient failures qualify. Historical amounts remain independent of current rates. The 19 December private check followed the Phase 3 direct Gemini test and Phase 5 protected Gemini check. Unlike the 113 automated cases, it used real Groq HTTP after a synthetic Gemini 429. An independent read confirmed the failed primary and pending secondary before dispatch.

One real openai/gpt-oss-20b completion under a 64-token cap returned HTTP 200 and finished with stop in 1,000 ms (1,040 ms logical). One unit, one successful request and two attempts remained. The 95 tokens comprised 78 input and 17 completion including 7 reasoning. Cache count stayed null. The stored rates, independent estimate and admin known subtotal agreed at USD 0.0000193800. The synthetic primary retained unknown cost and caused zero real Gemini calls. No retry occurred. Exhaustion returned 429 and revoked access returned 401 without provider activity. The isolated gateway shut down.

Phase 7 review checklist includes a practical configurable maximum budget, per-key and process-wide concurrency protection, patched Node.js, Docker build verification, secret scanning across Git history, a local database stop/restart check and independent developer source review. These remain open.
