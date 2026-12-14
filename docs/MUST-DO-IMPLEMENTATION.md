# Must-Do Items Implemented

Following the triage of open gaps, the two items judged **must-do before go-live**
were implemented. Penetration testing (the third) is listed honestly as not
something I can self-certify.

---

## 1. OpenAPI specification + Swagger UI `[DONE]`

**Why it was the top priority:** two clients (React Native + Next.js) are built
independently. Without a machine-readable contract they drift on field names,
payload shapes, and status codes, and that cost recurs for the life of the
project.

| What | Where |
|---|---|
| Spec (source of truth) | `src/docs/openapi.js` — OpenAPI 3.0.3, 118 operations |
| Runtime document | `GET /api/v1/openapi.json` |
| Interactive UI | `GET /api/v1/docs` (disabled in production unless `ENABLE_API_DOCS=true`) |
| Route inventory | `src/routes/registry.js` — populated as routers are mounted |

**Drift protection.** `tests/openapi.test.js` compares the documented operations
against the mounted routes **in both directions**:

- a documented operation that is not mounted fails;
- a mounted operation that is not documented fails.

It also asserts that genuinely public endpoints carry no security requirement and
that authenticated ones carry `bearerAuth`. A forgotten spec update is now a test
failure, not a silent lie.

The document records the important behavioural rules that clients get wrong:
the 403/404 distinction, that payments are manual with no gateway, that
`verifiedAmount` is `null` without payment-read rights, that the QR token is
opaque, and that the waiting list and password reset return `501`.

---

## 2. Shared rate-limit store `[DONE]`

**The gap:** `express-rate-limit` defaults to an in-memory store, which is
per-process. With N instances behind a load balancer an attacker receives N× the
attempts — the limiter silently stops meaning what it says.

**The fix:** `REDIS_URL` is now supported (`src/config/rate-limit-store.js`).

- **Unset** → in-memory store. Correct and zero-infrastructure for a single
  instance.
- **Set** → `rate-limit-redis`, so counters aggregate across every instance.
- Each limiter namespaces its keys (`rl:login`, `rl:refresh`, `rl:sensitive`).
- If Redis is configured but unreachable, the app logs the failure and falls
  back to memory rather than failing every request.
- The connection closes during graceful shutdown.

Verified by `tests/rate-limit-store.test.js` (URL parsing, empty-string handling,
invalid URL rejection) without requiring a live Redis.

---

## 3. Penetration test — NOT done, and not something I can close

I cannot satisfy this one, and saying otherwise would be dishonest. I audited
this codebase myself (`SECURITY-AUDIT.md`, 39 probes), but an audit by the author
of the code has a structural blind spot regardless of how careful it is.

**What is needed:** someone who did not write this sits down for a few hours and
tries to break it — the payment-proof path, the QR/attendance path, and the
department/event scoping are the three places worth their time.

---

## Verification

- Full suite: **539 passed / 539**, 39 files (was 526).
- `npx eslint .` — clean.
- `/api/v1/openapi.json` → 200 with 118 operations; `/api/v1/docs` → 200.

## Still open (unchanged, deliberately)

- CI pipeline and automated dependency scanning.
- Tracing/metrics.
- Load testing (low value until there is real traffic data).
- 4 remaining npm advisories confined to the Prisma CLI toolchain.
