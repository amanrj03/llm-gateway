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
