# RentOk LLM Gateway

Give each application its own revocable API key and request allowance while keeping provider credentials on the server. The gateway proxies text chat to Gemini, can switch once to Groq and records estimated spend per key in PostgreSQL.

Gateway `https://rentok-llm-gateway-xioe.onrender.com` · [Health](https://rentok-llm-gateway-xioe.onrender.com/health) · [GitHub](https://github.com/amanrj03/llm-gateway) · [Engineering decisions](DECISIONS.md) · [AI development log](AI-LOG.md)

## Evaluator quick start

Use Bash and curl. Check readiness first. The base path has no UI. Free hosting can take about a minute to wake after inactivity. If the first probe fails, wait and check **health only** again. Expect HTTP 200 with `status: ok` and a request ID.

```bash
export GATEWAY_URL=https://rentok-llm-gateway-xioe.onrender.com
curl -i "$GATEWAY_URL/health"
```

For chat, supply the privately issued virtual key as `GATEWAY_KEY`. The following command prompts without echoing it. A separate evaluator key was issued with ten lifetime units. Paste it at the hidden prompt. Only send non-sensitive content because fallback can share the conversation with both providers.

```bash
read -rsp 'Virtual API key: ' GATEWAY_KEY && echo
printf 'Authorization: Bearer %s\n' "${GATEWAY_KEY:?Set GATEWAY_KEY}" |
  curl -q -i --header @- "$GATEWAY_URL/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"Say hello."}],"maxOutputTokens":64}'
```

**Each committed admission consumes one lifetime request unit**, even if generation or delivery later fails. Repeating a request may spend another unit.

Illustrative HTTP 200 response. Wording, counts and timing vary.

```json
{
  "requestId": "11111111-1111-4111-8111-111111111111",
  "data": {
    "provider": "gemini", "model": "gemini-3.1-flash-lite",
    "text": "Hello!", "finishReason": "stop",
    "usage": {"inputTokens":8,"outputTokens":2,"thinkingTokens":null,"cachedInputTokens":null,"totalTokens":10},
    "estimatedCost": "0.0000050000", "currency": "USD", "latencyMs": 702
  }
}
```

## Features and stack

- Separate admin and virtual bearer authentication, one-time key disclosure, revocation and guarded budget edits.
- Atomic PostgreSQL admission, durable attempt history, token counts, historical price snapshots and per-key totals.
- Buffered Gemini chat, conditional Groq fallback, fixed-window traffic limits and per-key and per-process concurrency limits.
- One Render Docker service and Neon PostgreSQL 18 in Singapore.

JavaScript ES modules on Node.js 22.24.0 in production. [Locked dependencies](package-lock.json) include Express 5.3.0, Prisma Client and PostgreSQL adapter 7.10.1, pg 8.23.1, Zod 4.6.7, Pino 10.4.0, Vitest 5.1.2 and Supertest 7.3.2.

## Architecture

```mermaid
flowchart TD
    C[Client] --> Gate[Shared chat gate and virtual key authentication]
    Gate --> V[Validate JSON and messages]
    V --> L[Key rate and concurrency checks]
    L --> B[Check config and deadline, then reserve budget]
    B --> I[Commit pending attempt]
    I --> G[Gemini]
    G -->|Eligible and enabled| T[Commit handoff and recheck time and connection]
    T -->|Allowed| Q[Groq]
    T -->|Skipped| F[Finalize attempt and request]
    G -->|No switch| F
    Q --> F
    F --> R[Response or safe error]
    A[Admin bearer] --> K[Key management and usage reports]
    K --> DB[(PostgreSQL)]
    Gate --> DB
    B --> DB
    I --> DB
    T --> DB
    F --> DB
```

## API reference

| Method | Path | Bearer | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | None | Check PostgreSQL readiness without inference |
| POST | `/admin/keys` | Admin | Issue a virtual key, returning its secret once |
| GET | `/admin/keys` | Admin | List metadata and balances |
| PATCH | `/admin/keys/:id` | Admin | Change activity or request limit |
| GET | `/admin/usage/:keyId` | Admin | Inspect lifetime totals and paginated history |
| POST | `/v1/chat/completions` | Virtual | Generate text using the contract above |

Chat uses a **custom contract** with no full OpenAI compatibility. Send JSON up to 32 KiB with 1–16 nonblank messages of at most 4,000 characters each. An optional leading `system` message precedes alternating `user` and `assistant` turns starting and ending with `user`. `maxOutputTokens` accepts integers 1–1,024 and defaults to 256. Streaming, tools and client model overrides are unsupported.

### Operator examples

Use a local server and a privately configured `ADMIN_API_KEY`. These illustrative response excerpts omit unrelated fields. Never publish the creation response. Use the returned UUID for `KEY_ID` and the one-time `data.apiKey` only for chat.

```bash
LOCAL_URL=http://127.0.0.1:3000
printf 'Authorization: Bearer %s\n' "${ADMIN_API_KEY:?Set ADMIN_API_KEY}" |
  curl -q -i --header @- "$LOCAL_URL/admin/keys" \
  -H 'Content-Type: application/json' -d '{"name":"Demo","requestLimit":1}'
```

```json
{"data":{"id":"22222222-2222-4222-8222-222222222222","name":"Demo","apiKey":"<shown once>","isActive":true,"usedRequests":0,"remainingRequests":1}}
```

Creation returns 201. After a chat, inspect usage and revoke access with the same key ID.

```bash
printf 'Authorization: Bearer %s\n' "${ADMIN_API_KEY:?Set ADMIN_API_KEY}" |
  curl -q -i --header @- "$LOCAL_URL/admin/usage/${KEY_ID:?Set KEY_ID}?limit=10"
printf 'Authorization: Bearer %s\n' "${ADMIN_API_KEY:?Set ADMIN_API_KEY}" |
  curl -q -i --header @- -X PATCH "$LOCAL_URL/admin/keys/$KEY_ID" \
  -H 'Content-Type: application/json' -d '{"isActive":false}'
```

Usage and revocation respectively return 200 on success.

```json
{"data":{"logicalRequests":{"total":1,"succeeded":1,"failed":0,"pending":0},"providerAttempts":{"total":1,"succeeded":1,"failed":0,"pending":0},"knownEstimatedCost":"0.0000050000","currency":"USD","unknownCostAttempts":0,"incompleteUsageAttempts":1,"nextCursor":null}}
```

```json
{"data":{"id":"22222222-2222-4222-8222-222222222222","isActive":false,"usedRequests":1,"remainingRequests":0}}
```

Both list operations accept `limit` (default 20, maximum 50) and `after`. Pass the previous `nextCursor` until null. Keys use ascending key IDs and a top-level cursor. Usage uses newest requests first and `data.nextCursor` containing a request ID. Totals cover the entire key history.

Application errors include `requestId` and `error.code`. Expect 400 for invalid fields, 401 for rejected credentials, 404 for missing resources, 409 for reducing a budget below usage, 413/415 for size/media errors and 422 for provider safety blocks. A 429 can indicate exhaustion, rate or key concurrency. Only rate windows supply `Retry-After`. Unexpected errors return 500, invalid provider output 502, unavailable services or accounting 503 and timeouts 504.

## Local setup

Use npm, PostgreSQL 18 and a Node version satisfying [package.json](package.json) (`^22.12.0 || ^24.0.0`). The following assumes a local PostgreSQL login with permission to create databases. On PowerShell use `Copy-Item .env.example .env` and `npm.cmd` if needed.

```bash
git clone https://github.com/amanrj03/llm-gateway.git
cd llm-gateway
npm ci
cp .env.example .env
createdb -h 127.0.0.1 -U postgres rentok_dev
createdb -h 127.0.0.1 -U postgres rentok_test
```

Set `DATABASE_URL` in the ignored `.env` to the local development database. Create an ignored `.env.test` containing only the test URL. Use the appropriate local login and port, percent-encode credentials and omit query parameters. For example, with a login configured separately, the URL shapes are `postgresql://127.0.0.1:5432/rentok_dev` and `postgresql://127.0.0.1:5432/rentok_test`. Test mode requires loopback. Check for inherited environment overrides before migration.

Leave the admin placeholder in place for the generator. Configure `GEMINI_API_KEY` privately for live chat. Local fallback defaults off. Enabling it requires `GROQ_API_KEY`. Tests mock provider HTTP and need neither provider key.

```bash
npm run admin:generate
npm run db:validate
npm run db:generate
npm run db:migrate
npm run db:migrate:test
npm test
npm start
```

The default local origin is `http://127.0.0.1:3000`. The admin generator writes to `.env`. Set the shell variable separately for the operator examples.

### Docker

After migrating a separate database reachable from the container, prepare a private env file outside the checkout with the [production settings](docs/DEPLOYMENT.md#environment-configuration), including a TLS database URL, admin and Gemini credentials and port 3000. Use a test deployment of your own. Container loopback points to the container itself.

```bash
docker build -t rentok-gateway .
docker run --rm --env-file "$HOME/rentok-runtime.env" -p 127.0.0.1:3000:3000 rentok-gateway
```

Render verified remote Docker startup. The local Docker engine was unavailable.

## Budget and accounting

A conditional update and pending logical row commit together. Rejection before admission spends nothing. A fallback adds a second attempt under the original unit. The chat response describes the serving attempt. The admin report adds known stored estimates across all outcomes, including priced failures. Missing measurements stay null. A missing category can coexist with a calculable price. Check both unknown-cost and incomplete-usage counts. [List-price estimates](docs/DEPLOYMENT.md#pricing-and-provider-contracts) are independent of actual billing.

## Fallback and resilience

The gateway tries Gemini once. With fallback enabled, network errors, per-call timeouts, throttling and selected server errors can trigger one Groq call. Safety, credentials, configuration, invalid responses, cancellation, accounting failures and an exhausted overall deadline cannot trigger a switch. There are no automatic retries.

The default 8-second attempt cap fits inside a shared 20-second execution deadline. A switch requires at least 250 ms and a connected caller before and after committing the failed primary and pending secondary. Both providers could process and charge for the same conversation. Aborting a local wait cannot guarantee upstream cancellation.

## Testing and verification

| Evidence | Observed result |
| --- | --- |
| Automated suite | 130 tests across nine files with real local PostgreSQL where needed and mocked provider HTTP |
| Direct Gemini adapter | One authorized local call, 8 input and 2 output tokens |
| Protected local gateway | Real Gemini, HTTP 200, one debit, one attempt and matching USD 0.0000050000 estimate |
| Local fallback | Synthetic Gemini 429, one live Groq call, HTTP 200, two attempts and one debit |
| Remote Docker | Render built and started Linux Node 22.24.0 as non-root with fallback enabled |
| Public checks | Readiness, role separation, temporary key management, usage inspection and revocation |
| Production inference | Controlled HTTPS greeting returned 200 from Gemini, 4 input and 9 output tokens, USD 0.0000145000 estimated. Exhaustion returned 429 and revocation 401. Production fallback remains untested |

## Deployment and limitations

Free hosting can sleep. Local rate and concurrency counters reset on restart and do not coordinate across instances. Request counts cannot guarantee a monetary ceiling. Interruptions can leave pending records with no automatic reconciliation. Client retries can consume new units because the API has no idempotency guarantee.

See [deployment and operations](docs/DEPLOYMENT.md), [security review](docs/SECURITY-REVIEW.md) and [requirement coverage](docs/IMPLEMENTATION-PLAN.md).
