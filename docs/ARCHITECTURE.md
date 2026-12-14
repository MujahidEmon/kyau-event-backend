# Architecture

**Document role:** Proposed architecture for the backend. **`PROJECT_CONTEXT.md` is the top-level source of truth**; this document elaborates §7 without overriding it.
**Status:** Implemented. The modular monolith described here is live; see `docs/HANDOVER.md` for what is implemented versus deferred.

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved.

---

## 1. Style `[CONFIRMED]`

**Modular monolith.** Every business domain is a separate module; all modules run in one Express application against one PostgreSQL database.

- No microservices, Kubernetes, or distributed infrastructure for the initial release.
- Redis, queues, and Docker are optional and only introduced when a concrete requirement justifies them.
- One versioned API: `/api/v1`.

## 2. Layering `[CONFIRMED]`

```
HTTP Request
  → routes            URL definitions + middleware composition only
  → middlewares       authenticate → validate (Zod) → authorize (policy) → handler
  → controller        parse request context, call ONE service method, format response
  → service           business rules, transactions, cross-module orchestration
  → prisma client     persistence
  → centralized error handler → consistent response envelope
```

**Layer responsibilities `[CONFIRMED]`:**

| Layer | Responsibility | Must NOT contain |
|---|---|---|
| Routes | URL + middleware composition | Business logic |
| Controllers | Parse validated input, call service, format response | Business rules, transactions |
| Services | Business rules, orchestration, transactions | HTTP concerns |
| Repositories / data access | Prisma queries where separating persistence adds value | Business rules |
| Validators | Zod request validation | Side effects |
| Middlewares | Authn, authz, validation, rate limits, error handling, request context | Domain logic |
| Utilities | Small reusable helpers only | Domain logic |

**Rules `[PROPOSED]`:**

- Controllers stay thin (destructure validated input → call one service method → return).
- **Services call other modules' services, never another module's Prisma models directly.** This is the seam that keeps the monolith decomposable.
- **Transactions live in services**, never in controllers. `prisma.$transaction()` is the only place multi-step invariants are guaranteed.
- Zod is the single source of input truth, attached via a `validate({ body, query, params })` middleware.
- Express 5 propagates rejected promises to the error handler natively; no async-error shim.
- One response envelope everywhere (see §6).

## 3. Module Boundaries and Responsibilities

`[CONFIRMED]` boundaries from §7; table columns are `[PROPOSED]` internals.

| Module | Responsibility | Owns (proposed tables) | MVP |
|---|---|---|---|
| **auth** | Login, logout, refresh rotation + reuse detection, password change/reset, access-token verification, token revocation | `refresh_tokens`, `password_reset_tokens` | ✅ |
| **access-control** | Single authorization authority: permission catalog, `authorize(action, scope)` middleware, scope resolvers (global/department/event/self). **No HTTP routes; consumed by other modules.** | `roles`, `permissions`, `role_permissions` | ✅ |
| **users** | Profile read/update, scoped listing, activation/deactivation, role assignment, provisioning per approved policy | `users`, `user_roles` | ✅ |
| **departments** | Department CRUD, department admins, department scoping source | `departments` | ✅ |
| **event-categories** | Seed + list six approved categories; activation toggle | `event_categories` | ✅ |
| **events** | Event CRUD, lifecycle transitions, approval history, publication, discovery/filters, capacity counter, event assignments. **Sessions and speakers as sub-resources** (see note). | `events`, `event_status_history`, `event_assignments`, `event_sessions`, `speakers`, `event_speakers` | ✅ |
| **registrations** | Form definitions/answers, eligibility, deadline + capacity enforcement, duplicate prevention, status transitions + history, cancellation/withdrawal, waiting list (if approved) | `registration_form_fields`, `registrations`, `registration_answers`, `registration_status_history` | ✅ |
| **payments** | Per-event payment config, submissions (append-only), review decisions, refund records | `event_payment_configs`, `payment_method_accounts`, `payment_submissions`, `payment_reviews`, `refunds` | ✅ |
| **attendance** | Ticket issuance (opaque token, hashed), revocation/reissue, QR check-in, manual fallback, correction history | `tickets`, `attendance_records`, `attendance_corrections` | ✅ |
| **committees** | Committees, leads/members, responsibilities, tasks + status | `committees`, `committee_members`, `committee_tasks` | ✅ subset |
| **tours** | Tour extension of an event: destination, itinerary, consent, supervisors, transport/vehicle/group/seat | `tour_details`, `tour_itinerary_items`, `tour_groups` | Foundation |
| **media** | Upload handling, file records, purpose/ownership, private access, Cloudinary integration | `media_assets` | ✅ if creds |
| **notifications** | In-app notifications + event announcements, recipient targeting | `notifications`, `announcements` | Basic |
| **reports** | Permission-scoped aggregates + CSV export (formula-injection safe) | *(read-only over others)* | Basic |
| **audit-logs** | Append-only audit writer used by every module; secret-redacting | `audit_logs` | ✅ |
| **certificates** | Templates, PDF generation, verification, issue/revoke | — | Post-MVP |
| **feedback** | Feedback forms, eligibility, summaries | — | Post-MVP |

### 3.1 Deviation: sessions & speakers as sub-resources `[PROPOSED]`

§7 lists `sessions` and `speakers` as separate modules. **Proposal:** for the MVP, keep them as sub-resources inside `events` rather than standalone modules.

Rationale: they have no independent lifecycle, no independent authorization scope, and splitting them now creates cross-module joins and extra route registries for no benefit. Promote to modules later only if they grow (e.g. session-level attendance or speaker profiles reused across events). This preserves the boundary intent without premature decomposition. **Requires approval (DECISIONS.md D-E).**

### 3.2 `access-control` module `[PROPOSED]`

It exists for boundary purposes but exposes **no public routes**. Other modules import its service. It is the single place permission definitions and scope resolution live, satisfying §4's "avoid hardcoding role checks in controllers."

## 4. Cross-Cutting Components

Status legend: ✅ implemented · ⏳ pending (later prompt) · ❌ not applicable to MVP.

| Component | Responsibility | Status |
|---|---|---|
| `config/env.js` | Load + validate env with Zod at boot; fail fast with readable message; never print secret values; blank values treated as unset. | ✅ |
| `config/logger.js` | Pino with redaction paths (`authorization`, `password`, `refreshToken`, `token`, `tokenHash`, `proofUrl`, `signedUrl`, `reference`). | ✅ |
| `config/prisma.js` | `PrismaClient` singleton; `connectDatabase`/`checkDatabase`/`disconnectDatabase`. | ✅ |
| `config/cloudinary.js` | Cloudinary client from env; authenticated/private delivery. | ⏳ Prompt 14 |
| `middlewares/request-id.js` | Assigns `req.id`; trusts only well-formed inbound `X-Request-Id`; echoes `X-Request-Id`. | ✅ |
| `middlewares/validate.js` | Zod validation for body/query/params; aggregates all errors; results on `req.validated`. | ✅ |
| `middlewares/authorize.js` | `requireAuth()` + `authorize(keys, { mode, check })`; no hardcoded roles/permissions; deny by default. | ✅ |
| `middlewares/error-handler.js` | `notFoundHandler` + `errorHandler`: maps `AppError` → envelope; JSON parse/too-large mapping; stack only in development; logs with request id. | ✅ |
| `middlewares/authenticate.js` | Verify access JWT, load minimal user context, reject stale `tokenVersion`. | ⏳ Prompt 09 |
| `middlewares/rate-limit.js` | Global limit implemented in `app.js`; per-route limits (login, payment, check-in) added per module. | 🟡 global only |
| `middlewares/upload.js` | File buffer handling + type/size guard. | ⏳ Prompt 14 |
| `utils/app-error.js` | Typed error hierarchy (`AppError`, `ValidationError`, `Unauthorized`, `Forbidden`, `NotFound`, `Conflict`, `Unprocessable`, `FeatureUnavailable`). | ✅ |
| `utils/response.js` | Envelope helpers `success`/`created`/`noContent`/`error`. | ✅ |
| `utils/async-handler.js` | Optional async wrapper (Express 5 forwards rejections natively). | ✅ |
| `utils/pagination.js` | `paginationQuerySchema`, `getPagination`, `buildPaginationMeta`, `buildOrderBy` (sort allow-list). | ✅ |
| `utils/permissions.js` | Pure key matchers (`permissionMatches`, `hasPermission`, `hasAnyPermission`) with `*` / `resource:*` support. | ✅ |
| `utils/crypto.js` | Secure token generation + hashing. | ⏳ Prompt 16 |
| `utils/normalize.js` | Payment-reference normalization. | ⏳ Prompt 14 |

### 4.1 Request lifecycle (implemented order)

```
helmet → cors → requestId → pino-http → express.json/urlencoded → rate-limit
  → route middlewares (validate → requireAuth → authorize(…, check) → handler)
  → notFoundHandler → errorHandler
```

- Request ids are assigned **before** logging so every log line carries `req.id`.
- Validation runs **before** authorization so malformed input yields `400` even for unauthenticated callers.
- Handlers read validated query input from `req.validated.query` — Express 5 makes `req.query` a getter, so it must not be reassigned.
- `req.auth` (set by the future auth middleware) carries `{ userId, permissions[], departmentId, … }`; `authorize` consumes `req.auth.permissions` only and never inspects role names.

## 5. Authorization Architecture `[PROPOSED]`

The permission model (details in [ROLE-PERMISSIONS.md](ROLE-PERMISSIONS.md)):

- **Permission = `resource:action`**, e.g. `event:publish`, `payment:verify`, `attendance:checkin`.
- **Three grant channels**, union of grants wins, each grant carries a scope:
  1. **Role grant** — `role_permissions` (global or department-limited role).
  2. **Department scope** — a user's `departmentId` bounds department-scoped permissions.
  3. **Event assignment** — `event_assignments(user_id, event_id, assignment_type, permissions[])`; assignment types include organizer, verifier, committee lead/member, volunteer, scanner.
- **Deny by default:** no grant → `403`. Never fall through to allow.
- **Object-level check is mandatory (IDOR defense):** after route-level permission, the service re-checks that the resolved resource belongs to the caller's scope (`event.departmentId === user.departmentId` or an assignment exists). Route-level checks alone are insufficient.

Required outcomes (from §15):
- Organizer cannot verify payments for unassigned events.
- Department admin cannot read another department's events/registrations.
- Committee member cannot administer the event.
- Volunteer/scanner assigned to event A cannot check in event B.

## 6. API Conventions `[CONFIRMED]`

- Prefix all routes with `/api/v1`.
- Consistent resource naming and HTTP methods; appropriate status codes.
- Validate body, query, and route params with Zod.
- Pagination on list endpoints; filtering/sorting only where useful.
- Document endpoints and authorization requirements in OpenAPI.
- Never return internal stack traces in production.
- Never trust client-supplied user IDs, roles, prices, payment states, or permissions — derive from the authenticated session and database.
- Use transactions for multi-step critical workflows; use idempotency/uniqueness protections where duplicate requests could cause harm.

Response envelope `[CONFIRMED, adaptable]`:

```json
{ "success": true, "message": "Request completed successfully", "data": {}, "meta": null }
```

```json
{ "success": false, "message": "Validation failed", "errors": [] }
```

## 7. Proposed Folder Structure `[PROPOSED]`

```text
kyau-event-backend/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/            # incl. hand-written SQL for partial unique indexes
│   └── seed.js                # idempotent: roles + departments + categories + venues
├── src/
│   ├── config/
│   │   ├── env.js
│   │   ├── logger.js
│   │   ├── prisma.js
│   │   └── cloudinary.js
│   ├── middlewares/
│   │   ├── authenticate.js
│   │   ├── authorize.js
│   │   ├── validate.js
│   │   ├── error-handler.js
│   │   ├── not-found.js
│   │   ├── request-id.js
│   │   ├── rate-limit.js
│   │   └── upload.js
│   ├── modules/
│   │   ├── auth/
│   │   ├── access-control/       # service only, no routes
│   │   ├── users/
│   │   ├── departments/
│   │   ├── event-categories/
│   │   ├── events/               # + sessions & speakers sub-resources
│   │   ├── registrations/
│   │   ├── payments/
│   │   ├── attendance/           # tickets + check-in + corrections
│   │   ├── committees/
│   │   ├── tours/
│   │   ├── notifications/
│   │   ├── media/
│   │   ├── reports/
│   │   └── audit-logs/
│   ├── routes/
│   │   ├── index.js              # mounts /api/v1
│   │   └── health.routes.js
│   ├── utils/
│   │   ├── app-error.js
│   │   ├── response.js
│   │   ├── pagination.js
│   │   ├── crypto.js
│   │   └── normalize.js
│   ├── docs/
│   │   └── openapi.js
│   ├── app.js                    # express app assembly (no listen)
│   └── server.js                 # http listen + graceful shutdown
├── tests/
│   ├── setup.js
│   ├── helpers/
│   └── *.test.js
├── docs/
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

**Module file convention:** `<name>.routes.js`, `<name>.controller.js`, `<name>.service.js`, `<name>.validation.js`, `<name>.policy.js` (allowed actions + scope resolvers), `<name>.constants.js` (enums/transition tables) — **only files a module actually needs**.

**Deliberately NOT created:** empty index barrels, a generic repository layer for every model, a `services/` mega-folder, TypeScript configs. §7 forbids structure theatre; repositories appear only where they add real value.

## 8. Cross-Module Data Flow `[PROPOSED]`

Dependency direction (a module may depend only on modules above/left it):

```
auth → users → departments → event-categories → events
events → registrations → payments → attendance
access-control, audit-logs, media, notifications  (shared, depended on by many)
reports  (depends on many; depended on by none)
```

- Access-control is imported by all write paths.
- Audit-logs is imported by every module that mutates sensitive data.
- Notifications are fire-and-forget; core registration/payment/attendance correctness must **never** depend on notification delivery.
- Reports are read-only and never imported by domain modules.

## 9. Key Technical Decisions & Risks

See [DECISIONS.md](DECISIONS.md). Notable architecture-relevant notes:

| Topic | Note |
|---|---|
| Partial unique indexes | Prisma's schema DSL cannot express them. Duplicate-registration prevention requires hand-written migration SQL (see WORKFLOWS §2). |
| Password hashing on Windows | Native `bcrypt`/`argon2` builds are painful on the current `win32` workspace; `bcryptjs` (pure JS) is acceptable per §6 `[OPEN — recommendation]`. |
| Test runner | ESM + Jest needs extra config; Vitest is native ESM `[OPEN — recommendation]`. |
| Time handling | All timestamps stored as `timestamptz`; comparisons in UTC; event timezone retained for display. |
| Concurrency | Capacity, check-in, and payment-reference dedup rely on DB transactions + constraints, never on application-level checks alone. |
