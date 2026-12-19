# Gateway design review

19 December 2026 · The developer approved D1–D4 and the bounded fallback implementation in D5 after AI-assisted review. The developer later confirmed the Groq Free Plan and authorized one isolated completion. Any further live calls require fresh approval. The developer retained Node 22 after compatibility review and requested configurable provider and total timeouts.

Phase 5 connects protected chat to Gemini with durable accounting. Automated gateway tests used real PostgreSQL and mocked provider HTTP. An independently authorized local HTTP check verified one real Gemini call through the full gateway on 19 December 2026, separate from the Phase 3 adapter test.

## Current scope

One Express service authenticates callers and forwards bounded chat requests to Gemini with optional Groq fallback. PostgreSQL enforces each key’s request allowance and retains usage for every attempt. Administrators can inspect spend and incomplete records without seeing conversations. [Public readiness](https://rentok-llm-gateway-xioe.onrender.com/health) and access controls passed without production inference.

```mermaid
flowchart TD
  C[Client] --> A[Request ID, virtual key, input checks]
  A --> L[Rate window and one logical concurrency permit]
  L --> B[PostgreSQL transaction, reserve and create pending request]
  B --> P[Record attempt and call Gemini]
  P -->|Terminal| U[Commit attempt and request outcome together]
  P -->|Eligible and enabled| T[Commit failed Gemini and pending Groq together]
  T --> Q{Connected and time left?}
  Q -->|Yes| G[Call Groq once]
  Q -->|No| U
  G --> U
  U --> R[Normalized response or safe error]
  M[Admin bearer] --> K[Key management and spend query]
  K --> D[(PostgreSQL)]
  B --> D
  U --> D
```

## 1. Service and response mode

**Decision** — How much API behavior should the gateway expose?

**Options** — Streaming reduces time to first text but complicates partial errors. A buffered response simplifies switching providers. Full provider compatibility increases the surface to validate.

**Recommendation** — One modular Express service with a small text-only, non-streaming contract. Keep provider translation in adapters. See the [plan](docs/IMPLEMENTATION-PLAN.md) for limits and routes.

**Reasoning** — The gateway can inspect finish reasons and usage before sending any text. No distributed coordination is needed beyond PostgreSQL.

**Trade-offs** — Clients wait for the full answer and need a custom response parser. Omit caching to avoid prompt retention and unclear accounting on hits.

**Failure scenarios** — Slow generation or reasoning tokens can exhaust the deadline or output limit. Never report an empty completion as a successful answer.

**Verification** — Test malformed, excessive and unsupported inputs, empty output, finish reasons and normalized real responses.

**Developer decision** — Approved for the weekend scope. One service avoids microservice overhead. Buffering simplifies accounting and error handling.

## 2. Credentials and trust boundaries

**Decision** — How should callers and administrators prove authority?

**Options** — Plaintext keys simplify recovery but expose reusable credentials on a database leak. SHA-256 supports indexed lookup of uniformly random secrets. HMAC adds a separate secret and rotation work. Signed tokens would still require database checks for revocation and quota.

**Recommendation** — Issue opaque vg_ keys with 32 random bytes from Node crypto, show once and persist only SHA-256 plus a short display prefix. Require an independent high-entropy admin bearer, compared using timing-safe fixed-length digests. Use HTTPS, validated server secrets, fixed provider URLs and allowlisted log fields. No bodies, auth headers, query strings, environment dumps, raw exceptions or upstream payloads in logs.

**Reasoning** — Random keys need no embedded claims. Database state already determines authorization. Fast hashing depends on strong random generation and is unsuitable for user-chosen passwords.

**Trade-offs** — Lost secrets require replacement. A shared admin secret provides no individual attribution.

**Failure scenarios** — A leaked bearer works until disabled. A database outage blocks authorization. Revocation after admission does not cancel in-flight work.

**Verification** — Inspect stored values, logs and error responses with synthetic secrets. Test role separation, revocation and failed lookups. Require developer inspection of generation, hashing, authorization, credential transport and sanitization.

**Developer decision** — Approved for randomly generated machine credentials, with one-time disclosure and a separate timing-safe admin check. The developer confirmed independent source review at deployment approval.

**Implemented in Phase 2.** The generator uses 32 cryptographically random bytes (256 bits) so there is no short human password to guess. The vg_ prefix and base64url encoding make the opaque token recognizable. The database retains an 11-character display prefix and the full-token SHA-256 digest for indexed verification. Displaying eight encoded random characters leaves 208 random bits undisclosed. The digest cannot be used directly as a bearer credential. Creation returns the original once to limit exposure. Subsequent queries select only metadata. An unexpected uniqueness conflict fails without returning the candidate secret.

The server requires a separate adm_ credential. A format check screens obvious weak configuration but cannot prove entropy. Generate it randomly. Fixed-size digest comparisons avoid length exceptions. Distinct credential domains keep a caller from managing other keys. A shared administrator still lacks personal attribution. Disabling a key retains historical relationships and counters. Unknown and disabled virtual credentials share one public 401 error.

Authentication attaches only the key ID. Charging here would spend budget before request validation. The reservation transaction rechecks active status and remaining budget because revocation can occur after authentication. Already admitted requests may finish.

## 3. Budget unit and concurrency

**Phase 7 controls.** A lifetime allowance cannot bound bursts of slow calls. One fixed window needs one counter per active key. Sliding timestamps smooth boundary bursts at higher memory and implementation cost. A shared pre-authentication ceiling bounds chat lookups without trusting proxy headers. It can also deny legitimate clients during floods. Keep edge controls and deploy a single replica. A restart resets temporary controls. Redis and distributed queues would add operational dependencies for a guarantee this deployment does not require.

Valid requests count toward rate even when capacity or PostgreSQL later refuses them. Check the key and instance synchronously before taking either slot. There is no queue or partial acquisition to unwind. One permit spans admission, sequential fallback and durable completion because the attempts never overlap. A finally block releases it on all exits. PostgreSQL commits a lifetime unit alongside its pending record. Pre-admission rejections have no execution to charge. The configured ceiling leaves previous budgets intact.

**Decision** — When does a request consume quota?

**Options** — Successful-only charging is friendlier during outages but requires reservation and refund rules. Token or money caps require a safe pre-call upper bound and reconciliation. Counting admissions gives an exact request ceiling.

**Recommendation** — Charge one lifetime unit per authenticated, valid admission, including eventual failures. No charge for rejections or second attempts. In one short transaction perform a parameterized conditional increment by key ID requiring active status and usedRequests below requestLimit. Require one returned row and insert the pending request before commit. On zero rows distinguish disabled from exhausted without admitting. Never keep a transaction open during inference.

**Reasoning** — Draft for developer review. Callers can bypass local counters and separate clients cannot see one another's spending. The gateway controls the credential and can enforce a common rule before any chargeable work. At PostgreSQL Read Committed, the competing update waits and rechecks the predicate after the winner commits. With one slot left, only the winner proceeds. If insertion fails, rollback restores the slot. See [transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html).

**Trade-offs** — Predictable admission at the expense of charging for some unsuccessful calls. Request count cannot bound exact dollar spend.

**Failure scenarios** — A crash after commit leaves a consumed unit and pending row. A lost commit acknowledgement must stop dispatch. A client retry is a new request. A hot key serializes updates.

**Verification** — Review parameterized SQL, race concurrent HTTP calls on real PostgreSQL, force insertion rollback, race revocation and confirm editing limits never resets consumption.

**Developer decision** — Approved including charging unsuccessful admissions. Invalid, unauthorized and exhausted requests consume nothing. A fallback adds no unit. The developer requires a rollback integration test for failed pending-record creation.

**Administrative edits.** Limit edits use Prisma updateManyAndReturn with a UUID predicate and usedRequests at most the requested limit. No client field can set usage. The row lock serializes concurrent edits and the predicate is rechecked after a concurrent writer commits. The follow-up lookup on zero matches only distinguishes 404 from 409. The database constraint remains in force.

**Phase 4 implementation.** Two callers can read the same final slot before either writes. A later unconditional write could lose an increment or violate the constraint. The gateway holds the provider credential and can require all instances to compete for that slot through one conditional PostgreSQL UPDATE. The tagged Prisma query binds the key UUID and updates updatedAt explicitly. Read Committed rechecks qualifying rows after waits. The first committed increment takes the last slot. If the first writer rolls back, another writer can still reserve it.

The same short transaction inserts the pending UsageLog keyed by the middleware's fresh UUID. A duplicate primary key aborts both writes. Provider work begins only after commit so no row lock or pooled transaction waits on a network call. A post-commit crash or provider failure retains the charge and pending row until accounting can resolve it. A lost commit acknowledgement is ambiguous. Stop dispatch and preserve evidence. Client retries receive fresh IDs and may consume more units. There is no idempotency key or automatic refund.

If revocation wins the lock, the waiting reservation fails. If admission wins, revocation takes effect for later admissions. A reduction that wins can close the last slot. A losing reduction below committed consumption gets 409. An increase can allow more work without resetting counts. An already exhausted request may be rejected before an increase commits. After a missed update the key lookup only chooses 401 for inactive or absent keys versus 429 for active keys. A later admin edit can make that diagnostic stale. Never admit on that read or promise a reset time.

**Verification.** Two pools sharing rentok_test admitted exactly 1 of 10 and 5 of 20. Pending UUIDs matched successful responses and provider spies. Tests observed actual blocking sessions for competing admissions and both orders of reduction, increase and revocation. A duplicate UUID rolled back the counter and timestamp. An unreachable database stopped dispatch with 503. These tests sample interleavings. Correctness relies on PostgreSQL predicates, transaction atomicity and the existing bound constraint.

## 4. Durable accounting

**Decision** — How much evidence should survive failures?

**Options** — In-memory asynchronous writes reduce latency but can disappear on exit. A durable queue adds operations. Synchronous writes add database latency and expose failures immediately.

**Recommendation** — Persist pending attempts before dispatch. Save the primary result and create any fallback attempt together. Save the last result and finalize the logical request atomically before replying. Use provider counts and decimal arithmetic. Sum known costs even on failures, count unknown attempts and show pending requests separately. Store neither prompt nor response.

**Reasoning** — One admission can incur two charges. A single final-response record would hide that distinction.

**Trade-offs** — More writes and a possible 503 after generation. Estimated USD reflects standard list rates only. The invoice may differ with discounts, free usage, caching or price changes.

**Failure scenarios** — If storage fails, stop further calls and return a safe 503 when possible. A crash after generation can lose counts and leave a pending attempt whose dispatch or billing cannot be proven. No automatic refunds or replays.

**Verification** — Inject write failures before and after calls. Reconcile two-attempt fixtures, unknown usage, zero usage, decimal rounding and restart persistence.

**Developer decision** — Approved. Immediate visibility justifies synchronous latency. Pending rows can expose gaps but cannot guarantee complete billing reconciliation.

## 5. Providers and failure policy

**Decision** — Should a transient failure send the same conversation to another vendor?

**Options** — Fail fast minimizes exposure and latency. One same-provider retry can recover a brief fault but shares the outage. A second vendor offers independent capacity.

**Implemented policy** — Try Gemini once and optionally Groq once for network failure, per-call timeout, 429 or 500/502/503/504. A single 20-second deadline from ingress prevents doubling the execution allowance. Each provider gets at most eight seconds including body consumption, clipped to time left. A fixed 250 ms minimum before and after the transition avoids starting a second call with almost no time. This is a heuristic, not a measured latency guarantee. Keeping it fixed avoids another deployment setting until we have latency data. Durable cleanup and response delivery may outlast the execution deadline.

**Reasoning** — A different vendor may remain available during an outage. Never reroute refusals, invalid inputs, local failures, client cancellations, ambiguous safety outcomes or provider credential/configuration errors. Surface configuration faults internally for correction. Return safe 503 on unavailable providers and 422 on explicit refusal.

**Trade-offs** — Extra latency, variable answers, two data processors and possible duplicate charges. A timeout can hide a primary refusal or billable work. If cross-provider disclosure is unacceptable, select fail-fast.

**Failure scenarios** — Both vendors may throttle, the primary may finish after cancellation, or an unexpected response may lack verifiable usage.

**Verification** — Simulate all branches, inspect call counts and timings, check sanitized failures, then smoke-test each provider with approved access.

**Developer decision** — The developer approved one admitted request, at most two separately recorded attempts, and a shared deadline. They accepted second-vendor disclosure, increased latency and possible double billing. The default is Gemini alone. Enabling fallback is explicit. The implementation suite used mocked providers for all 113 tests.

**Phase 6 verification decision.** Phase 3 tested Gemini directly and Phase 5 tested the protected Gemini route. To exercise fallback without a second live vendor call, the private process alone enabled fallback and intercepted Gemini with a synthetic 429. PostgreSQL showed a failed primary and pending secondary before the single live Groq dispatch. The logical request succeeded on one budget unit.

The synthetic attempt retained null usage, cost and pricing snapshot. The interception establishes zero real Gemini spend for this check. A production 429 alone would not establish that. Groq's stored standard-text snapshot for `openai/gpt-oss-20b` dated 2026-12-19 used USD 0.170 input, 0.090 cached input and 0.360 output per million. Missing cache metadata left the count null and all 78 input tokens at regular price. The 17 completion tokens included 7 reasoning tokens. (78 × 0.170 + 17 × 0.360) / 1,000,000 = USD 0.0000193800. Admin history and lifetime totals agreed with this known estimate, with one unknown cost and two incomplete usage breakdowns. Actual charges were not checked.

**Phase 6 implementation.** Gemini remains primary because the full local gateway succeeded with it in Phase 5. Groq offers independent capacity and a compatible text contract. Among its production options, GPT-OSS 20B has lower published prices and higher advertised throughput than 120B. The larger model may serve demanding tasks better. The gateway prioritizes a low-cost fallback with low reasoning effort and never chooses a model from caller input. Model cards and caveats appear in [the pricing notes](README.md#groq-documentation-checked-19-december-2026).

One admission represents the caller's request. Another increment would charge the caller for our recovery policy. A second attempt still creates independent provider exposure, so a short transaction records the failed primary and pending secondary together before dispatch. The logical row stays pending until the final transaction. A rollback leaves the prior durable state and stops execution. A lost acknowledgement or crash can leave intent with no evidence of delivery. Explicitly skipped secondary dispatch carries a distinct error code and unknown usage. An active call interrupted by cancellation may already have incurred charges. Never retry accounting ambiguity by repeating inference.

An explicit safety refusal ends routing because sending it elsewhere could bypass a safety decision. Free-form refusals and lost responses cannot always be identified. The adapter only returns assistant content and omits reasoning. Gemini counts thoughts separately. Groq includes reasoning within completion tokens. Historical snapshots preserve that distinction. The serving response describes only its own attempt. Administrative history shows per-request known estimated subtotal and unknown-cost count. Both are required to interpret partial expenditure.

### Provider evidence checked 19 December 2026

One authorized private request on 19 December 2026 confirmed authentication and access to `gemini-3.1-flash-lite`. The returned model matched configuration. The greeting finished with `stop` in 1,264 ms under a 64-token cap. Google reported 8 input, 2 candidate output and 10 total tokens. Thinking and cache counts remained null. The total reconciled without additional reasoning tokens and the estimate used regular input pricing. (8 × 0.25 + 2 × 1.50) / 1,000,000 = USD 0.0000050000. The developer confirmed free-tier status. Actual billing was not measured. This Phase 3 check covered only Gemini.

| Candidate | Text API mapping | Standard USD per million input / output tokens |
| --- | --- | --- |
| Gemini `gemini-3.1-flash-lite` | [generateContent](https://ai.google.dev/api/generate-content) maps turns to contents and parts, assistant to model. Read visible candidate text, modelVersion and usageMetadata. | [0.25 / 1.50](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite). Output includes thinking. Check [lifecycle](https://aistudio.google.com/docs/deprecations) before launch. |
| Groq `openai/gpt-oss-20b` | [Chat completions](https://console.groq.com/docs/api-reference) accepts messages. Read choices message content, model and usage prompt_tokens and completion_tokens. Exclude reasoning from returned text. | [0.17 / 0.36](https://console.groq.com/docs/models). Listed for production. |

For ordinary uncached text, divide the sum of input tokens times input rate and billable output tokens times output rate by one million. Count Gemini candidate and separately reported thinking tokens once. Verify field semantics and cached-token handling with fixtures before assigning costs. Preserve known counts and leave cost null for unresolved categories, unknown model mapping or incomplete usage. Never infer counts from string length.

### Phase 3 implementation choices

Retain stable Gemini 3.1 Flash-Lite for its low standard text price, confirmed access and simple non-streaming REST call. [3.5 Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) is another stable option. One short greeting provides insufficient evidence to tune the eight-second timeout or predict reasoning overhead. Keep model defaults for reasoning and filter thought parts. Revisit the model before its documented retirement.

Native fetch keeps retries, headers, redirect policy and cancellation explicit. An SDK would reduce manual response handling but introduce another dependency and retry behavior to audit. The adapter owns Gemini translation. Its strict chat schema and normalized error metadata can be reused by a future router. Buffering allows refusal and usage checks before delivery. Timeout covers the body. No raw upstream exceptions or response objects leave the adapter.

Use reported counts because text length cannot reveal cache usage or reasoning. The [mapping and estimate policy](README.md#google-references-checked-19-december-2026) separate candidate output, thoughts and cached subsets. List pricing excludes account-specific billing adjustments.

### Phase 5 accounting implementation

The server supplies Gemini configuration explicitly to mount protected chat. App instances without that integration retain the admin-only surface. Missing provider configuration fails before admission. Persisting a separate pending attempt before network I/O adds a write but makes interrupted execution visible. A crash in this gap leaves intent without proof of delivery. External calls run outside transactions to avoid holding a connection or lock during inference.

Pending creation failure prevents dispatch. Best-effort failure marking requires a pending request with no attempts, guarding against ambiguous writes. A final transaction changes only pending rows and commits both terminal statuses together before sending any text. On accounting failure return 503 and never retry inference. This can withhold an already generated answer, but avoids reporting unaccounted success. Disconnects still permit finalization. Process termination can leave unresolved work. Omitting prompts and generated text limits sensitive data retention without reducing spend visibility.

Approved nullable thinking, cached and total counts preserve provider detail without imposing one universal sum. Existing configuredModel and actualModel already distinguish intended and reported identity. When an estimate is computed, store its decimal rates, currency, tier, assumptions, source and verification date in JSONB. This duplicates a small amount of metadata but avoids a separate pricing catalog and keeps historical amounts independent of later prices. A failed attempt can still have known usage or cost. Unknown values remain null.

The administrative read uses a short Repeatable Read snapshot because separate queries could otherwise disagree during finalization. Request and attempt groups are counted independently. SQL aggregates persisted USD costs and token subsets across all outcomes. Bounded history uses a key-scoped cursor, the key/time index and the request/attempt primary key. Prisma loads related attempts in a batch. Lifetime totals still scan the key's history. Add a wider pagination index or rollups only if measurements justify them.

### Live accounting evidence

The configured and actual model were gemini-3.1-flash-lite. Both request and attempt succeeded, with 735 ms elapsed and 702 ms provider latency. The stored standard-text snapshot dated 19 December 2026 had USD rates per million of 0.250 regular input, 0.025 cached input and 1.500 output including thoughts. With 8 input and 2 output tokens, (8 × 0.250 + 2 × 1.500) / 1,000,000 = USD 0.0000050000. Response, database and administrative subtotal agreed. The 10-token total reconciled. Missing cache data used regular pricing and missing thoughts required no additional output for the estimate. Both fields stayed null. Thus one incomplete usage breakdown coexisted with zero unknown costs. Actual billing remains unverified.

The one-unit key admitted one request. Exhaustion returned 429 and revocation returned 401, with no additional provider fetches or records. One call cannot establish typical latency or availability.

## Before submission

**Phase 8 deployment proposal.** Render can build the existing Dockerfile and handle HTTPS. A single instance preserves the intended local rate and concurrency limits, with temporary overlap possible on deployment. Neon keeps accounting independent of ephemeral app storage and avoids the free Render database's 30-day expiry. Both free services can sleep, making readiness after inactivity a release check.

One application pool of ten direct Neon connections preserves session settings. Consider transaction pooling if connection demand grows. A separate direct migration role keeps schema privileges and migration races out of startup. Production database and administrative credentials are isolated. The existing provider keys share their projects' quotas. A verified idle wake completed within the connection timeout, so it remains unchanged. See the [runbook](docs/DEPLOYMENT.md) for account, TLS, cost and rollback checks.

**Accounting review.** NOT_DISPATCHED_CANCELLED and NOT_DISPATCHED_DEADLINE confirm a skipped secondary call. Other failures may have reached the provider even when usage is missing. An upstream HTTP rejection can establish contact, while a generic timeout or cancellation alone cannot prove dispatch. Pending records establish intent only. Preserve unknown costs and avoid inference retries for reconciliation. The existing fields convey these limits without rewriting history.

Replace proposals with verified behavior and a three-to-four sentence build summary. Confirm personal reasoning, select the least confident decision and argue both sides. Confirm cuts and boilerplate use. Candidate extra-week work includes reconciling stale pending attempts and handling client retries with idempotency keys. Validate priorities against observed failures.
