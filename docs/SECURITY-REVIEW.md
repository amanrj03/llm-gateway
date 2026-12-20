# Security review

The developer confirmed an independent review of the preflight source on 20 December 2026. Codex also inspected implementation paths and ran automated checks. The developer's confirmation applies to that preflight snapshot. It does not establish personal authorship, independent discovery of the recorded defects or a third-party security audit.

## Implemented controls

- One admin bearer manages keys and reports. Separate random virtual bearers permit chat. The service persists digests and display prefixes, returns the secret once and rechecks activity in the budget update.
- Strict schemas, a 32 KiB JSON limit, disabled inflation, duplicate-header rejection, bounded HTTP reception and local traffic gates limit malformed or excessive work. Trust proxy is off. A shared pre-authentication bucket avoids trusting caller-supplied forwarding headers.
- Parameterized SQL, database checks and transaction boundaries protect counters and historical ownership. Provider destinations are fixed, redirects are rejected and the client cannot supply an upstream URL or credential.
- HTTP responses set no-store, nosniff, a restrictive content policy, no-referrer and same-origin resource policy. Application logs use selected identifiers and metadata with additional Pino path redaction. Chat text is excluded from the accounting schema. The separate private smoke CLI can display a short preview.

## Verification and limits

The [test suite](../tests) exercises missing, malformed, duplicate, wrong-role and revoked credentials, forbidden fields, request limits, safe response projections, simulated outages, contention, rollback, cancellation and log capture. Real local PostgreSQL handles integration cases. Mocked HTTP isolates the providers. Controlled local provider checks and the [production release](DEPLOYMENT.md#release-evidence) are separate evidence.

The original release checked HTTPS, response headers, role separation, invalid bodies, key lifecycle and usage access. A sample of Render logs included 24 health events and no tested credential or bearer matches. A later read-only inspection found one existing successful Gemini record. The earlier caller and client-visible result remain unknown. Its exhausted key was revoked with confirmation. A separate controlled greeting returned HTTP 200. The exhausted and revoked requests returned 429 and 401 with no additional dispatch. No production fault injection or adversarial testing was performed.

### Secret scanning and dependencies

The local scan covers tracked working files, staged differences, commit messages and distinct historical file blobs reachable through refs and reflogs. It checks known local credentials and common provider, gateway, database URL and private-key patterns without reporting secret values. No matches were found in the reviewed scope. Unrecognized formats, untracked copies, external systems and history absent from this checkout remain outside that assurance.

The lockfile pins the transitive `effect` dependency to 3.22.1 through an override after an earlier advisory. Both `npm audit` and `npm audit --omit=dev` reported zero known vulnerabilities on 20 December 2026. This is a point-in-time registry result. The lockfile, tests and scan cannot rule out undisclosed defects.

### Production database privileges

Read-only privilege checks confirmed the runtime role has SELECT, INSERT and UPDATE on all three application tables. It lacks DELETE, CREATE on the public schema, UPDATE on migration history and membership in the migration owner's role. Runtime UPDATE still carries risk. Keep the migration URL outside the web service and verify server identity over TLS.

## Operational responsibilities and remaining risk

Rotate exposed credentials, disable compromised keys, restrict operator access, monitor unusual consumption and investigate stale pending rows. Review [rotation and rollback](DEPLOYMENT.md#credential-rotation) before a release. Protect client-side copies of bearer tokens. Redaction can miss free text and new field names. The single admin credential offers limited attribution and the shared traffic gate can deny legitimate callers. In-memory controls reset on restart and do not coordinate replicas.

The gateway cannot guarantee remote cancellation, billing accuracy, confidential processing by a second vendor or exactly-once delivery. Production fallback, interrupted shutdown, recovery and long-running availability remain unverified. The evaluator key was stored privately with ten unused units.

## Source review checklist

| Inspect | Purpose and invariant | Manual check | Interview question |
| --- | --- | --- | --- |
| [generateKey, digest](../src/lib/keys.js) and [createKey](../src/modules/keys/keys.service.js) | Generate 32 random bytes and return the bearer once. Store SHA-256 and a display prefix. | Compare create, list, update and usage projections. Search logs for raw fields. | Why does a high-entropy random key allow a fast digest? |
| [requireAdmin, requireVirtualKey](../src/middleware/auth.js) | Separate admin and caller authority. Compare fixed-length admin digests with timingSafeEqual. | Check duplicate headers, prefixes, active flags and lookup errors. | Why check revocation again inside admission? |
| [updateKey](../src/modules/keys/keys.service.js) and [keysRouter](../src/modules/keys/keys.routes.js) | Constrain issuance and preserve consumed units. | Follow both limit edits and a concurrent reduction below usage. | What happens when the configured ceiling drops? |
| [acquire, windowCounter](../src/middleware/protection.js) and [mountChat](../src/modules/chat/chat.routes.js) | Bound traffic and in-flight work before charging. | Check expiry, map cap, both checks before increment and finally after errors or disconnect. | What changes with a second replica? |
| [admitRequest](../src/modules/budget/budget.service.js) | Serialize contenders on the key row. | Trace tagged UPDATE predicates, RETURNING and the losing transaction in budget.test.js. | How can two reads of the last unit cause overspend? |
| [admitRequest](../src/modules/budget/budget.service.js) and [beginAttempt](../src/modules/usage/attempts.js) | Commit pending usage with admission, then record intent before dispatch. | Simulate failed inserts and lost acknowledgement. Distinguish a rolled-back reservation from committed intent. | When can a consumed unit have no provider attempt? |
| [postJson](../src/providers/provider-http.js), [generateGemini](../src/providers/gemini.js), [generateGroq](../src/providers/groq.js) | Keep credentials on fixed HTTPS origins. Bound fetch and body reading. | Check redirect rejection, header placement, abort propagation and visibility of generated content. | Can cancellation prove no charge occurred? |
| [ProviderError](../src/providers/provider-errors.js) and [routeProviders](../src/providers/provider-router.js) | Only eligible transient failures may switch once. | Check auth, safety, invalid response, 429, timeout and the two 250 ms guards. | Why exclude malformed output? |
| [transitionToGroq, finalizeRequest](../src/modules/usage/attempts.js) | Commit both transition writes together. Deliver success after finalization. | Trace rollback and the post-commit cancellation branch. Check that network I/O stays outside transactions. | What if the process dies before fetch? |
| [estimateCost](../src/lib/token-cost.js) and [pricingSnapshot](../src/config/pricing.js) | Preserve exact historical cost with provider-specific reasoning treatment. | Recalculate a cached request and one with missing totals. Inspect null propagation. | Why is Groq reasoning different from Gemini thinking? |
| [summary, getUsage](../src/modules/usage/usage.service.js) | Aggregate stored amounts consistently across outcomes within each response. | Check key-scoped cursor, tagged SQL, Repeatable Read and unknown counts. | When can known spend understate actual spend? |
| [handleError](../src/middleware/errors.js), [createApp](../src/app.js), [createLogger](../src/lib/logger.js) | Limit errors and logs to safe fields. | Exercise malformed JSON, SQL exceptions, upstream errors and unmatched paths. | Why avoid logging raw exception objects even with redaction? |
| [parseServerEnv](../src/config/env.js), [start](../src/server.js), [gatewayServer](../src/lib/http-server.js) | Fail closed on bad production settings and bound shutdown. | Check placeholder keys, fallback toggle, secret-free errors, listener limits and disconnected work. | What can remain pending after SIGTERM? |
| [Dockerfile](../Dockerfile) and [.dockerignore](../.dockerignore) | Limit build inputs and run the final Node process with reduced privileges. | Inspect every COPY, ARG, ENV, generated client location, USER and CMD. Confirm that no local secrets or private files enter a layer. | Why can deleting a copied secret in a later layer still expose it? |

Repeat these checks after changes to the corresponding paths. Use only isolated fixtures for failure tests.
