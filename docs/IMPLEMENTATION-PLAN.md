# Implementation plan and completion report

## Assignment boundary

The brief asks for a small deployed HTTP gateway, a working example, source, [engineering decisions](../DECISIONS.md) and an [AI usage record](../AI-LOG.md). It leaves the stack, host, budget unit, logging strategy, response format and failure policy open. This implementation focuses on the six required behaviors. A frontend, fine-tuning, complex tenancy and optional routing or caching extensions are outside scope.

## Requirement compliance

| Required outcome | Implemented | Locally verified | Production evidence | Outstanding verification |
| --- | --- | --- | --- | --- |
| Proxy a real model | Buffered text chat | Direct and protected Gemini calls | HTTP 200 with visible Gemini greeting | Other provider path |
| Issue virtual keys | One-time secret, digest lookup, admin lifecycle | Role separation, revocation, reactivation and safe projections | Temporary key issued, listed, edited and revoked during release checks | Private delivery of issued evaluator key |
| Enforce a per-key cap | Atomic lifetime admission | 1/10 and 5/20 wins, rollback, exhaustion and edit races | One debit, 429 on exhaustion and 401 after revocation | Production competing writes |
| Persist and query spend | Logical rows, attempt history, known totals and missing-data counts | Live estimates reconciled with stored results and admin totals | Client, database and admin agreed on USD 0.0000145000 | Actual invoice |
| Handle provider failure | One conditional Groq switch | Mocked errors and a synthetic Gemini 429 followed by real Groq | Fallback enabled at startup | Production handoff and failure paths |
| Deploy to a public URL | Render Docker and Neon PostgreSQL | Windows dependency rehearsal and loopback HTTP checks | Remote Linux startup, TLS, migrations, public health and admin checks | Long-running availability, host shutdown behavior and recovery |

## Implemented service

One JavaScript ES module process separates Express route construction from listener lifecycle. Zod validates input and configuration, Prisma and pg handle PostgreSQL, native fetch handles provider HTTP, and Pino emits selected metadata. [README](../README.md) contains setup and evaluator examples.

### Implemented HTTP contract

| Method and path | Behavior |
| --- | --- |
| GET /health | Public bounded database probe, 200 or 503 |
| POST /admin/keys | Admin issues a named key with a positive integer cap, 201 |
| GET /admin/keys | Admin lists metadata in ascending UUID order |
| PATCH /admin/keys/:id | Admin edits activity or cap, 409 if below consumed usage |
| GET /admin/usage/:keyId | Admin reads a consistent lifetime summary and newest-first request history |
| POST /v1/chat/completions | Virtual bearer submits text turns with optional leading system instruction and output cap. The response describes the serving attempt. |

The [message schema](../src/providers/provider-contract.js) requires alternating user and assistant turns starting and ending with user. Application errors carry a request ID and code. [Operator settings](DEPLOYMENT.md#environment-configuration) define the actual defaults and deployment overrides.

### Implemented relational model

| Table | Identity and invariants |
| --- | --- |
| ApiKey | UUID, unique digest, name and display prefix, active flag and timestamps. Usage stays between zero and a positive cap. |
| UsageLog | Request UUID, key reference, status and timestamps. Pending exactly when completion is absent. Key/time index supports history. |
| ProviderAttempt | Request UUID and ordinal 1 or 2. Provider, configured and observed model, status, duration, error, nullable token counts, JSONB pricing snapshot and USD decimal estimate. |

The [schema](../prisma/schema.prisma) and [migration history](../prisma/migrations) use restrictive foreign keys and seven SQL checks. A committed debit and pending request form one unit. Intent precedes external work. Handoff and finalization use separate short transactions. The report counts incomplete **attempts** independently from missing prices.

## Development sequence and actual evidence

The original **13-hour estimate** covered phases 0–9 within a weekend brief. It excluded external waiting time. No elapsed-work claim is implied.

| Phase | Estimated hours | Objective | Status | Actual evidence | Limitation |
| --- | ---: | --- | --- | --- | --- |
| 0 | 1 | Analyze scope | Complete | Developer reviewed the five decisions | Optional work deferred |
| 1 | 1.5 | Foundation | Implemented | Readiness and database tests, 10 passed | Health does not test providers |
| 2 | 1 | Virtual keys | Implemented | 24 passed including role isolation and guarded edits | Shared admin authority |
| 3 | 1.25 | Gemini | Implemented | 49 passed plus direct private live check | One sample cannot establish latency |
| 4 | 1.25 | Admission | Implemented | 64 passed including real row contention and rollback | Request units cannot cap dollars |
| 5 | 1.5 | Accounting | Implemented | Second migration, 82 passed plus protected local Gemini | Interruptions can leave pending work |
| 6 | 1.25 | Fallback | Implemented | 113 passed plus controlled local Groq | Both legs can incur cost |
| 7 | 1.5 | Hardening | Implemented | 130 passed including overload, cancellation and shutdown | Limits are process-local |
| 8 | 1.5 | Deployment | Deployed | Render Linux and Neon checks below | Free-tier availability |
| 9 | 1.25 | Submission | Documentation prepared | Source, examples, checks and evidence reviewed | Private evaluator handoff remains |
| 10 | 0 | Stretch | Deferred | No optional feature claimed | No semantic cache or model-quality router |

## Deployment decision and results

The local Docker engine was unavailable. The Windows rehearsal covered dependency installation, generation and imports. Render performed the actual Docker build and ran [bcba295](https://github.com/amanrj03/llm-gateway/commit/bcba295e41d9aa153ea1366e71b6f59d238f948d) on Linux as non-root. The public branch at the time of review contained a subsequent documentation commit. Neon PostgreSQL 18 in Singapore has both completed migrations with matching checksums.

The original release verification made no valid inference request. A later read-only check found one successful Gemini record and one consumed unit. It did not establish the caller or response delivery. A separate authorized production check verified client receipt and reconciled usage. See [operations and release evidence](DEPLOYMENT.md#release-evidence) and [security verification](SECURITY-REVIEW.md).
