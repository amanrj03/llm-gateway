# Engineering decisions

## What I built

I built a non-streaming HTTP gateway that lets applications use Gemini through independently revocable virtual keys. PostgreSQL enforces a lifetime request allowance for each key and stores a record of each provider attempt. The gateway can switch once to Groq for selected transient failures. Administrators can inspect usage and estimated expenditure without storing conversations.

## Request lifecycle

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Express gateway
    participant D as PostgreSQL
    participant G as Gemini
    participant Q as Groq
    C->>A: Bearer and chat messages
    A->>A: Assign ID and check shared traffic limit
    A->>D: Look up virtual key digest and activity
    A->>A: Validate body, acquire permits, check configuration and time
    A->>D: Conditional debit and pending request in one transaction
    alt No active key with remaining allowance
        A-->>C: 401 or 429 without dispatch
    else Admission committed
        A->>D: Commit pending attempt 1
        A->>G: Send translated conversation
        G-->>A: Result or failure
        opt Eligible failure and switch guards pass
            A->>D: Commit failed attempt 1 and pending attempt 2 together
            alt Still connected with enough time
                A->>Q: Send conversation once
                Q-->>A: Result or failure
            else Cancelled or out of time
                A->>A: Record skipped dispatch as final outcome
            end
        end
        A->>D: Commit last attempt and logical status together
        A-->>C: Serving result or safe error if connected
    end
```

Earlier gates can stop the request before admission. A failed accounting write interrupts this sequence. The [chat route](src/modules/chat/chat.routes.js) releases acquired permits in `finally`, including when the client disconnects.

## 1. One modular service with buffered responses

The client needs a stable text contract across two different vendor APIs. One Express process keeps routing, policy and accounting in a single request path. [App construction](src/app.js) accepts injected dependencies. [Startup](src/server.js) owns production wiring. Each adapter translates the shared [message contract](src/providers/provider-contract.js) and returns normalized metadata.

Separate services could scale independently but add network failures between admission, dispatch and delivery. Streaming could improve time to first text, but a refusal, malformed completion or failed write can arrive after bytes have escaped. Buffering allows the gateway to check visible text and commit the outcome first. It costs time to first byte and memory for the full upstream body. The input and output limits bound normal requests, though the transport has no separate response byte limit.

**Evidence.** [Adapter tests](tests/gemini.test.js) reject thought-only or blocked output. [Gateway tests](tests/gateway.test.js) withhold an otherwise valid answer when the terminal transaction fails.

## 2. Opaque keys and separate administrative authority

A shared provider credential on every client would make selective revocation and attribution impractical. Self-contained signed tokens would still need shared state for immediate revocation and budget edits. Instead, the [issuer](src/modules/keys/keys.service.js) returns a random 32-byte secret encoded as a virtual bearer once. Storage retains its SHA-256 digest and a short display prefix. High entropy makes a deterministic indexed digest appropriate for this lookup. A lost secret requires reissuance.

[Authentication](src/middleware/auth.js) rejects duplicate credentials and distinguishes virtual access from a separate operator secret compared as fixed-length digests. The trade-off is a lookup on each well-formed chat and one shared administrative identity with limited attribution. An unavailable lookup fails closed with 503. Revocation prevents future admissions but cannot retract an already dispatched request.

**Evidence.** [Key tests](tests/keys.test.js) compare creation, listing, updates, logs and database projections. Release checks exercised role separation and revoked a temporary key.

## 3. Count admissions and arbitrate them in PostgreSQL

**Why enforce at the gateway?** A caller can omit a local check. Even honest clients can each see one remaining unit and spend it simultaneously. The gateway controls the upstream credentials and can require a committed reservation from every caller before dispatch.

A read followed by a write of the computed balance can lose an increment while both requests proceed. A process mutex cannot coordinate multiple database clients. An explicit row lock would work inside a transaction, but a single [conditional update](src/modules/budget/budget.service.js) expresses the decision directly. It checks identity, activity and `usedRequests < requestLimit`, increments the stored value and returns the winning ID.

**The last unit.** At [Read Committed](https://www.postgresql.org/docs/current/transaction-iso.html), a competing update waits on the writer and rechecks the committed row. If the first writer commits the last debit, the second updates zero rows. A diagnostic lookup distinguishes inactive or missing keys from exhaustion. A concurrent edit can affect that diagnosis but cannot grant permission. If the first transaction rolls back, the waiting writer may still win. Limit reductions likewise check current usage in the write.

**Why insert the pending request in the same transaction?** A debit without a logical record could never be explained by the report. An insertion failure must undo both the increment and timestamp change. After commit, a provider failure retains the charge. This bounds repeat attempts even when upstream execution is uncertain, at the cost of occasionally charging for work that never reached a provider.

**Evidence.** [Two-pool tests](tests/budget.test.js) admitted 1 of 10 and 5 of 20, observed actual lock waits during edits and forced a duplicate request ID to check rollback. The two ten-way HTTP race fixtures raise per-key concurrency to ten so PostgreSQL sees the contenders. At the default of two, a traffic gate can reject them earlier.

## 4. Persist intent and outcomes synchronously

A background queue could shorten response time, but introduces a second delivery protocol and recovery work. Logging only after inference would erase the evidence of a crash during execution. The [accounting service](src/modules/usage/attempts.js) commits intent before dispatch and closes the last attempt with its parent in one transaction.

**Why keep network calls outside transactions?** A slow provider would occupy a connection and potentially a row lock throughout the wait. Rolling back SQL cannot reverse a remote charge. Short transactions leave explicit intermediate states instead.

**If accounting fails after inference**, the gateway withholds generated text and returns 503 `ACCOUNTING_UNAVAILABLE` when delivery is possible. A confirmed rollback leaves prior pending records intact. If an acknowledgement was lost, the commit may have succeeded. On first-intent failure, recovery marks the parent failed only if it is pending with no children. No blind replay or refund follows.

The [report](src/modules/usage/usage.service.js) reads a Repeatable Read snapshot per call, grouping logical requests separately from attempts. It sums known stored estimates across all outcomes and counts missing data. A later page has a fresh snapshot. See [pricing assumptions](docs/DEPLOYMENT.md#pricing-and-provider-contracts).

**Evidence.** An independent test connection observed pending intent at fetch time. Injected failures covered insertion, handoff, finalization and recovery. Mixed histories verified that changing current prices does not reprice past attempts.

## 5. One conditional switch from Gemini to Groq

Gemini Flash-Lite provided a low list price and a working text API in local verification. Groq offers a second inference service with different failure modes. Failing immediately would avoid secondary disclosure. Repeating the same provider could worsen throttling. [The router](src/providers/provider-router.js) permits one alternate attempt without retries or parallel dispatch.

Only classified network errors, per-provider timeouts, rate limiting and selected upstream failures qualify. Authentication, configuration, safety, malformed completions, exhausted overall time, cancellation and accounting errors do not. Both calls share the original deadline. A switch needs an enabled secondary, a connected caller and at least 250 ms remaining both before and after the handoff transaction. If the second check fails, attempt two records a skipped dispatch.

**Why one debit and two attempts?** The caller requested one answer. The gateway chose the second route. Separate rows retain each provider's latency, status and possible cost while the caller spends one allowance unit. The first provider may still execute after a local timeout. Both vendors may process the conversation and both may bill it.

**Evidence.** [Groq tests](tests/groq.test.js) and the gateway suite cover refusal, time limits, cancellation, switch ordering and dual failure. A controlled local check intercepted Gemini with a synthetic 429, then called Groq once. It demonstrated the switch without a real Gemini outage.

## Decision I am least confident about

Request-based budgeting was my least certain choice. A fixed unit makes admission predictable under concurrency and fit the assignment timeline. But a short greeting and a long conversation consume the same unit. A fallback can add another provider cost without changing the counter. This gives me a clear usage allowance without a financial ceiling.

For a strict spending limit I would reserve an estimated token or monetary amount before dispatch and reconcile it against measured usage afterward. That would require rules for concurrent reservations, the second provider, missing token counts and unresolved failures. I chose the simpler invariant for this scope.

## Deliberate cuts

- An administrative API answers the spend question without a polished frontend, individual operator accounts or complex tenancy.
- Streaming and full OpenAI compatibility would require partial-delivery rules and additional payload types. The gateway supports a small buffered text contract.
- One instance did not justify Redis, distributed queues or microservices. The trade-off is that local traffic counters reset on restart and multiply across replicas.
- No automated retry or reconciliation assumes an uncertain remote operation is free to repeat. A client retry receives a new ID and can spend another unit.
- Semantic caching would require conversation isolation, retention and cache-hit accounting. Local classification routing, quality-based routing and fine-tuning were outside the core requirements. No optional stretch feature was added.

## Deployment and failure boundaries

Render built and ran [bcba295](https://github.com/amanrj03/llm-gateway/commit/bcba295e41d9aa153ea1366e71b6f59d238f948d) as a non-root Linux Docker service alongside Neon PostgreSQL 18 in Singapore. Free hosting can sleep or hit quota limits. Process interruption can leave pending work. The [controlled production check](docs/DEPLOYMENT.md#release-evidence) returned a Gemini greeting over HTTPS with one debit and a matching stored estimate. Exhaustion and revocation blocked further dispatch. Production fallback remains unverified.

## What I would do with one more week

I would prioritize correctness and financial control before scaling this single-instance deployment.

1. Find stale pending records and investigate them against available evidence without replaying uncertain calls.
2. Introduce per-key idempotency with conflict detection and a policy for retries when answer text is not retained.
3. Design token and monetary holds with reconciliation for both provider legs.
4. Measure provider failures, latency, unusual usage and pending age, then alert on abnormal conditions.
5. Move rate limits and concurrency permits to shared storage such as Redis if multiple instances become necessary.
