# Development Plan

**Document role:** Milestones, task status, and the practical 10-day backend-first plan. **`PROJECT_CONTEXT.md` is the top-level source of truth** (§11–12).
**Status:** Implemented (MVP). The phases below are complete except where explicitly marked. See `docs/HANDOVER.md` for the authoritative implemented/partial/deferred split.

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved.

---

## 0. Current Status

| Item | State |
|---|---|
| Documentation (this set) | ✅ Complete (`docs/CHANGELOG.md` added) |
| ERD (`docs/ERD.md`) | ✅ Implemented — schema matches (see §13 of that doc) |
| API contract (`docs/API-CONTRACT.md`) | ✅ Implemented; OpenAPI drift-guarded |
| Backend foundation | ✅ app, config, middleware, health, tests |
| Prisma schema + migrations | ✅ Applied and verified against PostgreSQL |
| Application code | ✅ 96 operations across 16 modules |
| Git repository | ✅ Initialized |
| Database / Cloudinary credentials | ⚠️ Deployment prerequisite `[OPEN D-15]` |

## 1. 10-Day Backend-First Plan `[PROPOSED — refined from §12]`

The §12 baseline assumes ERD/architecture are done on Day 1. The prompt pack's own approval gates (ERD, permission matrix, API contract, schema) must each be reviewed, which is real elapsed time. This plan front-loads docs into Day 1 so gates don't stall code.

| Day | Focus | Deliverable | Gate |
|---|---|---|---|
| **1** | Requirements resolution + docs | README, PRD, ARCHITECTURE, WORKFLOWS, ROLE-PERMISSIONS, DECISIONS; resolve blockers D-1,2,4,5,6,9 | **Docs approved** |
| **1–2** | ERD + permission matrix + API contract (Prompts 03–05) | `docs/ERD.md` (Mermaid + data dictionary + indexes), final permission matrix, `docs/API-CONTRACT.md`, `docs/STATE-TRANSITIONS.md` | **Approve ERD → permissions → API contract** |
| **2** | Foundation (Prompt 06) | package.json, app/server, env validation, pino, helmet, CORS, rate limit, `/api/v1/health`, error handling, test runner + health test | Review |
| **2–3** | Prisma schema + migrations + seed (Prompt 07) | Models/enums/indexes, partial unique index SQL, idempotent seed (6 categories + roles), connection check | **Approve schema/migrations** |
| **3** | Shared utilities (Prompt 08) | validate/authorize/error/pagination/response/audit helpers; unit tests | Review |
| **3–4** | Auth + sessions (Prompt 09) | login/logout/refresh rotation/reuse detection/password change; auth middleware; rate limits | Security review |
| **4** | Authorization + scope (Prompt 10) | `access-control` service, department/event scope enforcement, deny-by-default; allow/deny tests | **Review scope tests** |
| **4–5** | Users + departments (Prompt 11) | profile, scoped listing, activation, role assignment, department CRUD; isolation tests | Review |
| **5** | Categories + events (Prompt 12) | category list/seed, event CRUD, lifecycle, approval, publish, discovery/filters; lifecycle + access tests | Review |
| **6** | Registrations (Prompt 13) | form fields/answers, eligibility, capacity, duplicate prevention, status history; **concurrency tests** | **Review concurrency tests** |
| **6–7** | Payments config + submission (Prompt 14) | per-event config, submission, proof upload, dedup normalization; invalid/deadline/dup/ownership tests | Review |
| **7** | Payment verification + refund records (Prompt 15) | verifier actions, transitions, history preservation, confirmation re-evaluation, refund records; permission + history tests | **Review history & permissions** |
| **8** | Tickets + attendance (Prompts 16–17) | secure token issuance, QR check-in, manual fallback, corrections; **duplicate/concurrent scan tests** | **Review concurrency tests** |
| **8–9** | Supporting: committees (subset), notifications (in-app), reports (basic), tours (foundation if time) | Prompts 18–21 | Review each |
| **9** | Integration + security pass (Prompts 22–23) | severity-ranked findings, fixes only in approved scope, regression tests | Review |
| **10** | Test-suite review + API docs + handover (Prompts 24–25) | full suite run with real numbers, OpenAPI matches code, README/env, implemented vs partial vs not-implemented | **Release gate** |
| **10 (if time)** | Deployment readiness (Prompt 26) | env checklist, migration procedure, backup/restore checklist, rollback | Not production-ready without security + restore verification |

## 2. Non-Negotiable Even If Slipping `[CONFIRMED]`

Do **not** cut: authorization, payment history, capacity protection, duplicate check-in protection, audit trail.

**Defer instead:** tour logistics, full committee workflows, certificates, feedback, push notifications, advanced analytics (§11.2).

## 3. Minimum Viable Client-Proof `[CONFIRMED]`

At least one real flow exercised end-to-end via Supertest integration test: **login → register → submit payment → verify → confirm → ticket → check-in**. Untested endpoints are not "done" (§11.1).

## 4. Task Backlog (Prompt-mapped)

All `TODO`. Order follows the plan above.

### Phase 0 — Planning
- [x] Prompt 01 — Project understanding report
- [ ] Prompt 02 — Initial documentation (this deliverable)
- [x] Prompt 03 — ERD drafted (`docs/ERD.md`) — **gate: awaiting approval**
- [x] Prompt 04 — Detailed permission matrix drafted — **gate: awaiting approval**
- [x] Prompt 05 — API contract + state transitions drafted (`docs/API-CONTRACT.md`, `docs/STATE-TRANSITIONS.md`) — **gate: awaiting approval**

### Phase 1 — Foundation
- [x] Prompt 06 — Backend foundation (app, config, middleware, health, tests)
- [x] Prompt 07 — Prisma schema implemented, validated, client generated; migrations pending a `DATABASE_URL` — **gate: apply after DB available**
- [x] Prompt 08 — Shared utilities & validation (validate, authorize, pagination, request-id, async-handler; tests)

### Phase 2 — Auth & access control
- [x] Prompt 09 — Authentication & sessions (login, refresh rotation + reuse detection, logout, password change, auth middleware, rate limits)
- [x] Prompt 10 — Authorization & scope enforcement (central permission catalog, role × department × event-assignment × committee resolver, `policy` middleware, deny-by-default) — **tests green**
- [x] Prompt 11 — Users & departments (profile read/update, scoped listing/filtering, status, role assign/revoke, department CRUD, audit, provisioning) — **tests green**

### Phase 3 — Events & registration
- [x] Prompt 12 — Event categories & events (categories allow-list, CRUD, lifecycle, approval/publish/cancel/complete/archive, discovery, history) — **tests green; approval policy D-5 and publish D-22 reported**
- [x] Prompt 13 — Registration (self-registration, form fields/validation, eligibility, capacity + concurrency, duplicate prevention, review, cancel, history) — **tests green; ticket issuance deferred to Prompt 16**

### Phase 4 — Manual payments
- [x] Prompt 14 — Payment config & submission (config, method accounts, submission, proof upload, duplicate detection) — **tests green; review decisions are Prompt 15; D-A/D-C defaults reported**
- [x] Prompt 15 — Payment verification & refunds (verify/reject/resubmission/notes, assigned-verifier authz, confirmation cascade, record-only refunds) — **tests green; D-10 refund authority reported**

### Phase 5 — Tickets & attendance
- [x] Prompt 16 — Secure ticket generation (256-bit opaque token, hash-at-rest, auto-issue on confirmation, owner retrieval, staff reissue, revocation) — **tests green; ticket schema corrected (partial unique index)**
- [x] Prompt 17 — QR check-in & manual attendance (atomic claim, event-scoped staff, window, corrections) — **tests green; correction-history schema fixed**

### Phase 6 — Supporting modules
- [x] Prompt 18 — Committee & task management (committees, leads/members, tasks, least-privilege scoping, audited) — **tests green**
- [x] Prompt 19 — Department tour foundation (destination, itinerary, consent, supervisor, groups/vehicles; reuses event registration/payment) — **tests green; seat allocation documented as post-MVP**
- [x] Prompt 20 — Notifications & announcements (in-app, owner-only reads, post-commit fire-and-forget emission) — **tests green; push/FCM post-MVP**
- [x] Prompt 21 — Basic reports & exports (registration/payment/attendance/committee summaries, participant list, CSV with formula-injection protection) — **tests green**

### Phase 7 — Quality & release
- [x] Prompt 22 — End-to-end integration review (`docs/INTEGRATION-REVIEW.md`); all findings fixed with regression tests — **tests green**
- [x] Prompt 23 — Security & authorization audit (`docs/SECURITY-AUDIT.md`); SEC-1..4 fixed; zod upgraded; D-A resolved (`docs/SECURITY-HARDENING.md`) — **tests green**
- [x] Prompt 24 — Test-suite review (22 unit files, 20 integration files; all suites run in CI against real PostgreSQL)
- [x] Prompt 25 — API documentation & handover (`docs/HANDOVER.md`; OpenAPI spec + Swagger UI, drift-guarded by tests) — **tests green**
- [x] Prompt 26 — Deployment readiness: CI pipeline (`.github/workflows/ci.yml`), env checklist, migration procedure. Live hosting/domain/backup policy remains `[OPEN D-15]`.

## 5. Documentation Still Required (`PROJECT_CONTEXT.md` §13)

| File | Status |
|---|---|
| `README.md` | ✅ Created (Prompt 02) |
| `docs/PRD.md` | ✅ Created |
| `docs/ARCHITECTURE.md` | ✅ Created |
| `docs/WORKFLOWS.md` | ✅ Created |
| `docs/ROLE-PERMISSIONS.md` | ✅ Implemented and enforced in `permissions.constants.js` |
| `docs/DEVELOPMENT-PLAN.md` | ✅ This file |
| `docs/DECISIONS.md` | ✅ Created |
| `docs/ERD.md` | ✅ Implemented — schema matches |
| `docs/API-CONTRACT.md` | ✅ Implemented; OpenAPI drift-guarded |
| `docs/STATE-TRANSITIONS.md` | ✅ Implemented and enforced in code |
| `docs/CHANGELOG.md` | ✅ Created |

## 6. Infrastructure Prerequisites `[OPEN]`

These do not block docs but block later prompts:

- **PostgreSQL** connection string — blocks Prompt 07 migrations and all integration tests.
- **Cloudinary** credentials — blocks Prompt 14 (payment proof) and media.
- **Git repository** — should be initialized before code; §14 git discipline assumes it exists.

## 7. Definition of Done (`PROJECT_CONTEXT.md` §15)

A feature is complete only when: business rules understood and documented; input validation exists; auth/authz enforced; constraints/transactions considered; success and failure handled; tests written **and run**; API docs updated; sensitive data protected; integrated with the app; limitations documented.
