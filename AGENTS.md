# AGENTS.md — agent contract for `kyau-event-backend`

This is the file a coding agent should load first. It is the **normative** contract
for work in this repository: read order, current state, the decisions that must not
be "fixed", architecture invariants, real commands, Git/GitHub protocol, and the
definition of done.

Relationship to the other docs:

| Document | Role |
|---|---|
| `PROJECT_CONTEXT.md` | Top-level **product** source of truth. Wins on product intent. |
| **`AGENTS.md`** (this file) | **Agent protocol.** Wins where it overlaps with `docs/MASTER-PROMPT.md`. |
| `docs/MASTER-PROMPT.md` | The long-form narrative version of this same protocol (paste-into-a-session style). Keep it in step when this file changes. |
| `docs/HANDOVER.md` | What is actually implemented, partial, and absent **today**. |
| `docs/DECISIONS.md` | Confirmed / proposed / open decisions. |

If a document disagrees with the code, the **code is current behavior**: report the
drift and fix the document as part of the task.

---

## 1. Read before you touch anything

Read in this order, and read only what the task needs:

1. `PROJECT_CONTEXT.md` — product source of truth.
2. `docs/HANDOVER.md` — implemented / partial / not implemented (§4.4 lists the
   intentional authorization deviations; §8 is the feature status).
3. `docs/ARCHITECTURE.md` — module boundaries, layering, authorization model.
4. `docs/ROLE-PERMISSIONS.md` **and**
   `src/modules/access-control/permissions.constants.js` — the permission catalog
   (`PERMISSION_KEYS`, `ROLE_DEFINITIONS`, `ASSIGNMENT_GRANTS`,
   `COMMITTEE_ROLE_GRANTS`).
5. `docs/WORKFLOWS.md` and `docs/STATE-TRANSITIONS.md` — the state machines.
6. `src/docs/openapi.js` and `docs/API-CONTRACT.md` — machine-readable and narrative
   API contracts.
7. `docs/DASHBOARD-NEXTJS.md` — client integration rules, when the task is UI.
8. `git status`, `git log --oneline -10`, and the files you are about to change.

Do not skip step 8. The working tree frequently contains uncommitted or untracked
work that belongs to someone else. Never discard it, stage it, or "clean it up".

---

## 2. Current state — verify, do not assume

- Express 5, JavaScript **ES Modules only** (no TypeScript), PostgreSQL, Prisma 6,
  Zod 4, JWT access tokens + hashed rotating refresh tokens, `bcryptjs`, Pino,
  Helmet, configurable CORS, rate limiting (optional Redis store), Cloudinary-backed
  private media, OpenAPI 3.0.3, Vitest + Supertest, ESLint flat config.
- API prefix `/api/v1`. Every response uses
  `{ success, message, data, meta }`; errors use
  `{ success: false, message, code, errors? }`.
- **OpenAPI is drift-guarded, in both directions.** `src/routes/registry.js` records
  every mounted route; `tests/openapi.test.js` fails when a mounted route is not
  documented *or* a documented route is not mounted. Adding a route without touching
  `src/docs/openapi.js` breaks the suite.
- Operation counts in the docs disagree (README says 151, `docs/HANDOVER.md` §1 says
  138). Trust `openapi.json` / the registry, not a prose number.
- `KYAU-Admin-Dashboard.html` is a single-file **design prototype**, not the
  production client. The admin dashboard is a separate Next.js app; mobile is React
  Native + Expo.
- `docs/HANDOVER.md` §8.4 still claims "No CI pipeline" while
  `.github/workflows/ci.yml` exists. Known drift — correct it when you next touch
  that file.

---

## 3. Intentional open decisions — do NOT "fix" these silently

These are **product decisions**, not bugs. They are enforced in the code as listed,
and changing any of them requires explicit product-owner approval recorded in
`docs/DECISIONS.md`.

| ID | Current behavior in code | Enforced at |
|---|---|---|
| **D-5 (resolved 2026-12-14)** | Two-stage approval: HOD (`DEPT_ADMIN`) holds `event:hod_approve` / `event:hod_reject`; final `event:approve` / `event:reject` remain Super-Admin-only. No actor may approve their own event. See `docs/DECISIONS.md` §3.5. | `permissions.constants.js`, `events.service.js` |
| **D-22** | Organizers cannot publish their own events; publishing needs a higher rank after approval | `permissions.constants.js` (`ORGANIZER` and `ASSIGNMENT_GRANTS.ORGANIZER` omit `event:publish`) |
| **D-10** | Only `SUPER_ADMIN` records refunds | `permissions.constants.js` (`payment:record_refund` only via `*`) |
| **D-F** | A Department Admin is **not** a payment verifier for their department; verifiers are assigned per event | `permissions.constants.js` (`DEPT_ADMIN` omits `payment:verify`/`payment:read_proof`) |
| **D-3** | Email password reset is unavailable — `POST /auth/password/forgot` returns `501`; use the admin-issued single-use token flow | `auth.routes.js` (501 handler) / `users.service.js` |
| **D-12** | Attendance is event-wide only; there is no session-level attendance | `attendance` module |
| **D-H** | `DEPT_ADMIN` cannot create users or assign roles | `permissions.constants.js` (`user:create`, `user:assign_role` omitted) |

Also unresolved and **not to be guessed**: D-2, D-7, D-8, D-9, D-11, D-14,
D-15, D-C, D-D, D-E, D-17, D-27, D-29, D-30, D-32. See `docs/DECISIONS.md` §3.

If a task appears to require one of these, stop and report the blocker — or
implement only the approved portion — instead of widening authorization or inventing
a policy.

---

## 4. Architecture and invariants

**Modular monolith**, one Express app, one PostgreSQL database. No microservices,
Kubernetes, or queues without a concrete, approved requirement.

```
routes → middlewares (validate → authenticate → authorize(policy)) → controller (thin)
       → service (business rules + transactions) → Prisma
       → notFoundHandler → errorHandler
```

- Controllers parse validated input, call **one** service method, format a response.
  No business logic in routes; no HTTP concerns in services.
- **Transactions live in services.** `prisma.$transaction()` is the only place
  multi-step invariants hold.
- **Services call other modules' services, never another module's Prisma models.**
  That seam is what keeps the monolith decomposable.
- `req.validated.*` is the only input source. Express 5 makes `req.query` a getter —
  never reassign it.

Modules (`src/modules/`): `auth`, `access-control` (service only, **no routes**),
`users`, `departments`, `event-categories`, `events` (sessions + speakers +
assignments as sub-resources), `venues`, `registrations`, `payments`, `attendance`
(tickets + check-in + corrections), `committees`, `tours`, `notifications`, `media`,
`reports`, `dashboard`, `certificates`, `feedback`, `audit-logs`.

**Authorization = role × department × event assignment.** Three grant channels
(role → `role_permissions`, department scope, `event_assignments`) union into a
principal's permission sets. Rules:

- **Deny by default.** No grant → `403`. Never fall through to allow.
- **Enforce twice:** route-level policy **and** an independent object-level scope
  check in the service (IDOR defense). A route guard alone is insufficient.
- **`403` = no capability at all. `404` = capability exists but the target is
  outside your scope** (or you are a participant asking for someone else's record).
  404 is deliberate so existence is never disclosed.
- Never gate on role names; gate on permission keys. Add a permission by updating
  `permissions.constants.js`, the matrix docs, the route policy, the service check,
  and tests.
- Never trust client-supplied `userId`, `role`, `price`, `status`, or permission.

**Domain invariants (never relax these):**

- **Registration status and payment status are separate state machines.**
- A registration is `CONFIRMED` only when approval and (for paid events) a verified
  payment are both satisfied. Tickets are issued only for confirmed registrations.
- **Capacity, duplicate registration, duplicate payment reference, and duplicate
  attendance are protected by DB transactions + constraints**, never by app-only
  checks. Partial unique indexes and PostgreSQL exclusion constraints are written as
  hand-written migration SQL (`prisma/migrations/`, plus
  `prisma/sql/init_constraints.sql`).
- **Payments are manual.** There is no gateway. Never claim automatic MFS/bank
  verification. Submissions and review decisions are append-only; resubmission never
  overwrites prior evidence.
- **Proofs and participant documents are private.** No public URLs, no constructed
  storage paths. Readable by the owner or an assigned verifier only; staff access is
  audited.
- **QR payloads carry an opaque token only** — no PII. Token hashes at rest; check-in
  is atomic and event-scoped.
- Audit sensitive mutations. Never log or return passwords, tokens, hashes, proof
  contents, or secrets.
- Timestamps are `timestamptz` in UTC; the event timezone is retained for display.

---

## 5. Real commands and the CI mirror

Run from the repository root.

```bash
npm install
npm run dev                  # node --watch src/server.js  → :4000
npm run lint                 # eslint .
npm test                     # vitest run  (integration suites need a DB)
./scripts/test-with-db.ps1   # Windows: loads .env, forces TEST_DATABASE_URL, full suite
npx prisma validate
npx prisma generate
npx prisma migrate deploy    # CI/production. Never `migrate dev` against production
npm run prisma:seed          # idempotent: 9 roles + 10 departments + 6 categories + 4 venues
npm run db:check
```

`package.json` scripts: `dev`, `start`, `test`, `test:watch`, `lint`, `lint:fix`,
`prisma:generate`, `prisma:migrate`, `prisma:deploy`, `prisma:studio`,
`prisma:seed`, `db:check`, `docs:pdf`.

**CI** — `.github/workflows/ci.yml`, on push and PR to `main`, Postgres 16 service
container, in-flight runs cancelled per ref:

| Order | CI step | Local equivalent |
|---|---|---|
| 1 | `npm ci` | `npm install` |
| 2 | `npx prisma migrate deploy` | same, against a test database |
| 3 | `npm run prisma:seed` | same |
| 4 | `npx prisma generate` | same |
| 5 | `npx eslint .` | `npm run lint` |
| 6 | `npx vitest run` | `npm test` / `./scripts/test-with-db.ps1` |
| 7 | `node scripts/audit-gate.mjs` | `node scripts/audit-gate.mjs` |

Reproduce this locally before pushing. If a step cannot run here, say so explicitly —
**a green unit run is not a green full run.**

---

## 6. Git and GitHub protocol

Remote `https://github.com/MujahidEmon/kyau-event-backend.git`, default branch `main`.

**Commit** (local) when one logical unit is complete — code + tests + docs for that
unit, lint and the relevant tests green, tree coherent. Split unrelated work;
never bundle a feature with a formatting sweep.

**Push when any of these is true:**

1. A feature, fix, or docs change is complete, verified locally, and coherent.
2. You opened or updated a pull request for the work.
3. CI on `main` is red and you have a verified fix.
4. You are handing off / ending the session with a green local run.
5. The user explicitly asks you to push.

**Never push:** work in progress, failing tests, a broken build, secrets or `.env`
files, credentials, uploads, logs, `node_modules`, build output, generated junk, or
unrelated untracked files.

**Branching:** non-trivial code work branches from `main` as
`feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>`, then a PR into `main`.
Do not merge your own PR unless asked. Trivial docs-only changes may go straight to
`main` only if the user allows it. **Never force-push `main`**, rewrite shared
history, or delete remote branches without explicit approval.

**If CI is red, fix forward with a new commit** — do not amend or force-push
already-pushed history. If the push is rejected, rebase onto the remote, resolve,
rerun the checklist, push again.

`git status --short` in this repo currently shows a large, mixed set of changes. Stage
**explicit paths**; do not use `git add -A` / `git add .` while unrelated files exist.
Review `git diff --staged` before committing.

---

## 7. Commit format and pre-push checklist

```
<type>(<scope>): <imperative summary>

<why + notable detail: migration, permission change, breaking change>

Co-authored-by: CommandCodeBot <noreply@commandcode.ai>
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `security`.
Examples: `feat(venues): block publishing until room allocation is approved`,
`fix(payments): restrict proof access to assigned verifiers`.

Pre-push checklist — all must pass, CI repeats them:

```bash
git status --short
git diff --check
npm run lint
npm test                       # or ./scripts/test-with-db.ps1 on Windows
npx prisma validate            # if the schema changed
npx prisma generate            # if the schema changed
npx prisma migrate deploy      # only against a test/dev database
```

Stage explicit paths, review `git diff --staged`, keep `prisma/migrations` in version
control ([report the branch, commit hashes, push result, CI status, and PR URL](#8-definition-of-done-and-reporting)).

---

## 8. Definition of done and reporting

Before calling anything done:

- [ ] Business rules understood and documented.
- [ ] Input validated with Zod where untrusted input enters.
- [ ] Authentication **and** authorization enforced server-side, twice (route + object).
- [ ] DB constraints/transactions considered for every invariant above.
- [ ] Success and failure paths return stable error `code`s.
- [ ] Tests written **and actually run**; real pass/fail numbers reported.
- [ ] `src/docs/openapi.js` updated for every route change.
- [ ] Docs updated: `HANDOVER`, `DECISIONS`, `CHANGELOG` when notable, plus the
      specific contract/ERD/state doc.
- [ ] Migrations validated and never edited after being applied.
- [ ] No secrets in source or logs; sensitive data protected.
- [ ] No unrelated changes — `git diff` reviewed file by file.
- [ ] Lint clean.

**Honesty rule.** Never claim a test passed unless you ran it and saw it pass. The
PostgreSQL-backed integration suites **skip** without `TEST_DATABASE_URL` /
`DATABASE_URL`. If no database was available, say the integration tests were skipped
and state what that leaves unproven — several suites cover transactions, partial
unique indexes and concurrency that cannot be faked.

**Report back** with: (1) what changed and why, (2) files created/modified/deleted,
(3) schema or migration changes, (4) API/permission changes and their docs, (5) exact
commands run and their real results, (6) what was skipped and remains unproven,
(7) git state — commits, push result, CI status, PR link, (8) decisions needing
product-owner approval.

---

## Appendix A — Task templates

**Backend feature**

```text
Implement <feature> for <module>. Read the relevant route/service/validation files
and the OpenAPI entries first. Add the permission constant if a new capability is
introduced. Add unit/integration tests for success, validation, authorization
(allow + deny + out-of-scope), and the critical invariant. Update
src/docs/openapi.js and the matching docs. Run lint + the full suite, then commit and
push if green.
```

**Database change**

```text
Propose the schema change for <feature> against the current prisma/schema.prisma.
Explain the migration, constraints, indexes, and backfill before writing it. Do not
edit applied migrations. After approval, add the migration, update the seed if
needed, validate/generate, run the suite, update ERD/DECISIONS, and commit.
```

**Bug fix**

```text
Reproduce <bug> with a failing test first. Identify the root cause, not the symptom.
Fix the smallest correct surface, add a regression test, run lint + the suite, and
report the exact failure and fix. Push only after green.
```

**UI work (dashboard or prototype)**

```text
Improve <screen> without changing backend contracts. Gate actions by permission key
from GET /auth/me, never by role name. Cover loading, empty, error, and
permission-denied states. For the single-file prototype, keep it self-contained and
verify in a real browser at desktop and narrow widths. Include before/after
screenshots in the report.
```

## Appendix B — Quick reference

| Item | Value |
|---|---|
| API base | `/api/v1` |
| Envelope | `{ success, message, data, meta }` / `{ success: false, message, code, errors? }` |
| Permission catalog | `src/modules/access-control/permissions.constants.js` |
| OpenAPI source / guard | `src/docs/openapi.js`, `src/routes/registry.js`, `tests/openapi.test.js` |
| Stable error codes | `validation_error`, `unauthenticated`, `forbidden`, `not_found`, `invalid_transition`, `duplicate_registration`, `duplicate_payment_reference`, `capacity_exceeded`, `registration_closed`, `payment_window_closed`, `amount_mismatch`, `proof_required`, `payment_method_unavailable`, `not_paid_event`, `ticket_invalid`, `ticket_revoked`, `ticket_already_used`, `wrong_event`, `registration_not_confirmed`, `checkin_window_closed`, `rate_limited`, `refresh_token_reused`, `feature_unavailable`, `self_approval_forbidden`, `faculty_registration_disabled`, `permission_escalation`, `role_in_use`, `role_exists`, `user_inactive`, `assignment_exists`, `invalid_assignment_type`, `invalid_assignment_role`, `certificate_disabled`, `attendance_required`, `event_locked_after_registrations`, `venue_not_approved`, `event_incomplete`, `event_window_invalid`, `cancellation_window_closed`, `invalid_form` |
| Test DB | `TEST_DATABASE_URL` or `DATABASE_URL`; integration suites skip without one |
| Never commit | `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, uploads, logs, `node_modules`, `dist/`, `build/`, coverage |
| Never without approval | force-push, history rewrite, production migration, destructive DB command, changing a §3 decision |
