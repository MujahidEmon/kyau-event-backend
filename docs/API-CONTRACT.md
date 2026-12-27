# API Contract

**Document role:** Proposed REST API contract for the MVP. **`PROJECT_CONTEXT.md` is the top-level source of truth**; this contract elaborates §8 and depends on [ERD.md](ERD.md), [ROLE-PERMISSIONS.md](ROLE-PERMISSIONS.md), and [WORKFLOWS.md](WORKFLOWS.md).
**Status:** **Proposal for approval.** No endpoint is implemented. Per Prompt 05, wait for review before coding.
**Base URL:** `/api/v1`

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved business rule (return `501`/omit rather than guess).

**Permission references** (e.g. `U-01`, `PV-01`) point to rows in [ROLE-PERMISSIONS.md](ROLE-PERMISSIONS.md) §5. **State names** match [STATE-TRANSITIONS.md](STATE-TRANSITIONS.md).

---

## 1. Conventions

### 1.1 Authentication `[CONFIRMED]`

- Protected endpoints require `Authorization: Bearer <accessToken>`.
- Access tokens are short-lived JWTs. Refresh tokens are rotated; only hashes are stored.
- Endpoints marked **Public** need no token. **Optional** endpoints personalize output when a token is present.
- The server derives identity, role, department, and scope from the token + database. **Body-supplied user IDs, roles, prices, statuses, or permissions are ignored.**

### 1.2 Response envelope `[CONFIRMED]`

Success:

```json
{ "success": true, "message": "Request completed successfully", "data": {}, "meta": null }
```

Error:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [{ "field": "email", "code": "invalid_format", "message": "Enter a valid email" }]
}
```

List success uses `meta`:

```json
{ "success": true, "message": "OK", "data": [ ... ], "meta": { "page": 1, "limit": 20, "total": 137, "totalPages": 7 } }
```

### 1.3 Status codes `[PROPOSED]`

| Code | Meaning |
|---|---|
| 200 | OK (read/update success) |
| 201 | Created |
| 204 | No content (logout, delete, read-all) |
| 400 | Malformed request / validation error |
| 401 | Missing/invalid/expired access token |
| 403 | Authenticated but not permitted (role/scope/assignment) |
| 404 | Resource not found **or** not visible in caller's scope (no existence leak) |
| 409 | Conflict: duplicate, invalid state transition, capacity, already-used ticket, duplicate reference |
| 422 | Semantically valid but rejected by a business rule (e.g. registration closed) |
| 429 | Rate limited |
| 500 | Unexpected server error (never leak stack traces) |
| 501 | Feature not enabled / unresolved decision (e.g. password reset without email provider) |

**403 vs 404 rule (consistent across modules).**

| Situation | Status |
|---|---|
| The caller holds **no** capability at all (e.g. a student calling a staff endpoint) | **403** |
| The caller has the capability, but the target is outside their scope (another department's event, another user's resource) | **404** — existence is never disclosed |
| The caller is the participant and the resource is not theirs | **404** |

### 1.4 Pagination, filtering, sorting `[PROPOSED]`

- List endpoints: `?page=1&limit=20` (default 20, max 100). `meta` carries totals.
- `sort` accepts only an allow-list per resource (e.g. `startAt`, `-createdAt`). Arbitrary fields → `400`.
- Filtering: each list endpoint documents allowed filters. Unknown filters are ignored or `400` per endpoint note.
- Timestamps are ISO-8601 UTC (`2026-11-30T10:00:00Z`). Durations/money as decimal strings where precision matters.

### 1.5 Idempotency & concurrency `[CONFIRMED / PROPOSED]`

- `Idempotency-Key` header supported on critical POSTs (registration create, payment submit). Same key + same payload replays the stored result; same key + different payload → `409`.
- Database-level guarantees (see [STATE-TRANSITIONS.md](STATE-TRANSITIONS.md) §8): partial unique indexes for duplicate registration and duplicate payment reference; atomic `UPDATE ... RETURNING` for ticket check-in; `SELECT ... FOR UPDATE` for capacity.
- Every critical mutation runs in a transaction; side effects (status history, audit, ticket) happen inside it.

### 1.6 Standard query params for scoped lists

Inherited by all internal list endpoints unless noted:

| Param | Type | Notes |
|---|---|---|
| `page`,`limit` | int | pagination |
| `sort` | string | allow-listed |
| `q` | string | optional text search |

---

## 2. Error Codes (catalog)

`errors[].code` values used across the API:

| Code | Meaning |
|---|---|
| `validation_error` | Zod field failure |
| `unauthenticated` | 401 |
| `forbidden` | 403 |
| `not_found` | 404 |
| `invalid_transition` | 409 — illegal state change |
| `duplicate_registration` | 409 |
| `duplicate_payment_reference` | 409 |
| `capacity_exceeded` | 409 |
| `registration_closed` | 422 |
| `payment_window_closed` | 422 |
| `ticket_already_used` | 409 |
| `ticket_invalid` | 404 |
| `ticket_revoked` | 409 |
| `wrong_event` | 409 — ticket belongs to another event |
| `not_assigned_verifier` | 403 |
| `rate_limited` | 429 |
| `feature_unavailable` | 501 |

---

## 3. Authentication & Sessions

### 3.1 Endpoints

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| AU-01 | `POST /auth/login` | Authenticate and issue tokens | Public | — | `200` tokens | 400, 401, 429 |
| AU-02 | `POST /auth/refresh` | Rotate refresh token, issue new access token | Public (refresh token) | — | `200` tokens | 401, 409 (reuse), 429 |
| AU-03 | `POST /auth/logout` | Revoke refresh token family | Required | self | `204` | 401 |
| AU-04 | `GET /auth/me` | Current identity + roles + scopes | Required | self | `200` | 401 |
| AU-05 | `POST /auth/password/change` | Change own password | Required | self (U-03) | `204` | 400, 401 |
| AU-06 | `POST /auth/password/forgot` | Request reset token/link `[OPEN D-3]` | Public | — | `202` | 429, 501 |
| AU-07 | `POST /auth/password/reset` | Complete reset `[OPEN D-3]` | Public | — | `204` | 400, 501 |

`[OPEN D-1]` Whether a public **registration/signup** endpoint exists. If accounts are admin-provisioned, no `POST /auth/register`. **Not defined here** — deliberately omitted until D-1 resolves.
`[OPEN D-2]` Login identifier(s): email and/or studentId. Body shows both optional; server decides which are accepted.

### 3.2 `POST /auth/login` — detail

Request:

```json
{ "email": "student@kyau.edu.bd", "studentId": null, "password": "S3cret-pass" }
```

Validation: exactly one identifier present (`email` or `studentId` per D-2); `password` 8–128 chars.
Behavior: verify hash; on success bump nothing unless policy; issue access (TTL ~15m) + refresh (TTL ~7d). **Rate limit** 5/min per IP+identifier `[PROPOSED]`.
Errors: `401 unauthenticated` (generic message, no user enumeration), `429 rate_limited`.

Success `200`:

```json
{
  "success": true,
  "message": "Logged in",
  "data": {
    "accessToken": "eyJ...",
    "refreshToken": "opaque-rotating-token",
    "accessExpiresIn": 900,
    "user": { "id": "uuid", "fullName": "...", "roles": [{ "name": "STUDENT" }] }
  },
  "meta": null
}
```

### 3.3 `POST /auth/refresh` — detail

Request: `{ "refreshToken": "opaque-rotating-token" }` (or httpOnly cookie `[PROPOSED]`).
Behavior: look up **hash**; if rotated/revoked → reuse detected → revoke whole `family_id` and `401`. Otherwise rotate (new token, mark `replaced_by_id`), issue new access token.
Errors: `401`, `409` (reuse detected), `429`.
`[PROPOSED]` Cookie vs body transport — see open decision O-12.

### 3.4 `GET /auth/me` — response data

Returns `id`, `fullName`, `email`, `department`, `status`, `roles` (with scopes), and effective permission keys. Never returns `password_hash` or tokens.

---

## 4. Users & Departments

### 4.1 Endpoints

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| US-01 | `GET /users/me` | Own profile | Required | U-01 self | `200` | 401 |
| US-02 | `PATCH /users/me` | Update own profile | Required | U-02 self | `200` | 400, 401 |
| US-03 | `GET /users` | List users (scoped) | Required | U-04 (dept) / U-05 (all) | `200` | 403 |
| US-04 | `GET /users/{id}` | User detail (scoped) | Required | U-06 | `200` | 403, 404 |
| US-05 | `POST /users` | Provision account `[OPEN D-1,D-H]` | Required | U-07 | `201` | 400, 403, 409 |
| US-06 | `PATCH /users/{id}` | Update user | Required | U-08 | `200` | 400, 403, 404 |
| US-07 | `PATCH /users/{id}/status` | Activate/deactivate | Required | U-09 | `200` | 403, 404 |
| US-08 | `POST /users/{id}/roles` | Assign role | Required | U-10 | `201` | 403, 409 |
| US-09 | `DELETE /users/{id}/roles/{roleId}` | Revoke role | Required | U-10 | `204` | 403, 404 |
| US-10 | `GET /users/{id}/roles` | List roles | Required | U-06 | `200` | 403, 404 |
| DP-01 | `GET /departments` | List departments | Required | U-14 | `200` | 403 |
| DP-02 | `POST /departments` | Create department | Required | U-11 | `201` | 400, 403, 409 |
| DP-03 | `GET /departments/{id}` | Department detail | Required | U-14 | `200` | 403, 404 |
| DP-04 | `PATCH /departments/{id}` | Update department | Required | U-11 | `200` | 400, 403, 404 |
| DP-05 | `PATCH /departments/{id}/status` | Activate/deactivate | Required | U-12 | `200` | 403, 409 |
| DP-06 | `POST /departments/{id}/admin` | Set department admin | Required | U-13 | `201` | 403, 404 |

### 4.2 Queries & validation

- `GET /users` filters: `departmentId`, `role`, `status`, `q`. Dept Admin is **forced** to `departmentId = own`; a mismatched `departmentId` → `403`.
- `POST /users` body: `{ fullName, email?, studentId?, phone?, departmentId?, roleIds?: [] }`. Allowed only per D-1/D-H; `studentId`/`email` uniqueness enforced (`409`). **Never accept `password_hash`, `status`, or `token_version` from client.**
- `PATCH /users/me` body allow-list: `{ fullName?, email?, phone? }`. Student ID and department remain managed by the university; `phone` is the updateable contact no.
- `PATCH /users/{id}/status` body: `{ status: "ACTIVE" | "INACTIVE" }`; bumps `token_version` to revoke live access tokens.
- `POST /users/{id}/roles` body: `{ roleId, departmentId? }`; cannot grant a role broader than caller's; no self-escalation (`403`).

### 4.3 Implementation notes (Prompt 11 — implemented)

**Status codes as implemented:**

| Case | Response |
|---|---|
| Resource in another department (user or department detail/update) | **404** — never 403, so existence is not disclosed |
| Listing with a foreign `departmentId` | **403** |
| Protected/unknown fields in a body (`status`, `passwordHash`, `tokenVersion`, …) | **400 `validation_error`** (explicitly rejected, not silently stripped) |
| Duplicate `email`/`studentId`/department `code`/`name` | **409** |
| `POST /users` or role assign/revoke by a non-Super-Admin | **403** (D-H pending) |

**Provisioning (D-1).** `POST /users` is Super-Admin only and uses **admin-created
accounts**: the server generates a random initial password, returns it **once** in
the response (`data.initialPassword`), and stores only its bcrypt hash. No default
or known passwords are ever created, and no demo users are seeded. Public
self-registration remains absent (returns `501` if requested).

**Audit.** `user.create`, `user.update`, `user.update_self`, `user.status`,
`user.role.assign`, `user.role.revoke`, `department.create`, `department.update`,
`department.status` each write an `audit_logs` row inside the same transaction,
with sensitive fields stripped from summaries.

**Department deactivation** is blocked (`422 department_in_use`) while the
department has active users or non-archived events.

---

## 5. Event Categories

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| CAT-01 | `GET /event-categories` | List categories | Public | — | `200` | — |
| CAT-02 | `POST /event-categories` | Create category | Required | U-15 global | `201` | 400, 403, 409 |
| CAT-03 | `PATCH /event-categories/{id}` | Update / toggle active | Required | U-15 | `200` | 400, 403, 404 |

Validation `[CONFIRMED]`: only the six approved categories may be seeded/created. Attempts to create banned categories → `400 validation_error`. `isActive=false` hides from new events without deleting.

---

## 6. Events

### 6.1 Discovery & read

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| EV-01 | `GET /events` | Public discovery | Public/Optional | E-12 public | `200` list | — |
| EV-02 | `GET /events/{id}` | Event detail | Optional | E-12 public / E-13 internal | `200` | 403, 404 |
| EV-03 | `GET /events/{id}/status-history` | Lifecycle audit view | Required | E-13 | `200` | 403, 404 |

`GET /events` filters `[PROPOSED]`: `q`, `categoryId`, `departmentId`, `startAfter`, `startBefore`, `availability` (`has_capacity`), `sort` (`startAt` default asc). Public results are **always** filtered to `status=PUBLISHED AND visibility=PUBLIC`. Internal callers with `E-13` may pass `scope=mine` / `scope=department` (permission-checked) `[PROPOSED — see O-05]`.

`GET /events/{id}` for public returns no proof URLs, no participant data, no internal notes. Internal detail (assigned/dept) adds sessions, speakers, registration counts, payment summary.

### 6.2 Lifecycle mutations

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| EV-10 | `POST /events` | Create draft | Required | E-01 | `201` | 400, 403 |
| EV-11 | `PATCH /events/{id}` | Edit draft/published | Required | E-02 / E-07 | `200` | 400, 403, 404, 409 |
| EV-12 | `POST /events/{id}/submit` | Submit for approval | Required | E-03 | `200` | 403, 409 |
| EV-13 | `POST /events/{id}/approve` | Approve | Required | E-04 `[OPEN D-5]` | `200` | 403, 409 |
| EV-14 | `POST /events/{id}/reject` | Reject with reason | Required | E-05 `[OPEN D-5]` | `200` | 400, 403, 409 |
| EV-15 | `POST /events/{id}/publish` | Publish | Required | E-06 `[OPEN D-22]` | `200` | 403, 409, 422 |
| EV-16 | `POST /events/{id}/cancel` | Cancel | Required | E-09 | `200` | 400, 403, 409 |
| EV-17 | `POST /events/{id}/complete` | Mark completed | Required | E-10 | `200` | 403, 409, 422 |
| EV-18 | `POST /events/{id}/archive` | Archive | Required | E-11 | `200` | 403, 409 |
| EV-19 | `PATCH /events/{id}/registration-window` | Close/reopen registration | Required | E-08 | `200` | 403, 409 |

### 6.3 `POST /events` — detail

Request:

```json
{
  "title": "AI Research Seminar",
  "description": "...",
  "categoryId": "uuid",
  "departmentId": "uuid",
  "visibility": "PUBLIC",
  "audience": "UNIVERSITY",
  "venue": "Main Auditorium",
  "timezone": "Asia/Dhaka",
  "startAt": "2026-12-10T09:00:00Z",
  "endAt": "2026-12-10T13:00:00Z",
  "registrationOpenAt": "2026-11-25T00:00:00Z",
  "registrationCloseAt": "2026-12-08T23:59:59Z",
  "capacity": 200,
  "requiresApproval": true,
  "coverMediaId": "uuid",
  "contactEmail": "events@kyau.edu.bd"
}
```

Validation `[CONFIRMED]`:
- `endAt > startAt`; `registrationCloseAt <= startAt`; `registrationOpenAt < registrationCloseAt`.
- `capacity >= 0` (see O-08 for unlimited semantics).
- `categoryId` must be one of the six approved and active.
- `departmentId`: Dept Admin/Organizer must equal their own department (`403` otherwise); Super Admin may set any.
- `coverMediaId` must be an owned media asset with purpose `EVENT_COVER`.

Behavior: creates `DRAFT`, sets `created_by`, writes `event_status_history` (null → DRAFT), audit.
Errors: `400` validation, `403` scope, `404` category/department/media.

### 6.4 Lifecycle transition endpoints — bodies

- `submit`: no body. Guard: status `DRAFT`. Effect: `DRAFT → SUBMITTED`; notify approvers. `409 invalid_transition` otherwise.
- `approve`: body `{ "note"?: string }`. Guard: `SUBMITTED`; approver ≠ creator if D-21 approved. Effect: `SUBMITTED → APPROVED`.
- `reject`: body `{ "reason": string }` (required, 5–500 chars). Guard: `SUBMITTED`. Effect: `→ REJECTED`.
- `publish`: no body. Guard: `APPROVED`; required public fields present; dates still valid. Effect: `APPROVED → PUBLISHED`; `published_at=now`.
- `cancel`: body `{ "reason": string }`. Guard: `DRAFT|SUBMITTED|PUBLISHED`. Effect: `→ CANCELLED`; invalidates tickets; notifies participants; audit.
- `complete`: no body. Guard: `PUBLISHED` and `now >= endAt`. Effect: `→ COMPLETED`.
- `archive`: no body. Guard: `COMPLETED|CANCELLED`. Effect: `→ ARCHIVED` (read-only).
- `PATCH /registration-window`: body `{ "registrationCloseAt": "...", "registrationOpenAt"?: "..." }`. Guard: `PUBLISHED`; cannot set close in the past unless explicit flag `[OPEN]`; re-validates against `startAt`.

All transition endpoints return the updated event and `409 invalid_transition` on illegal state.

### 6.5 Sessions, speakers, assignments, announcements

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Errors |
|---|---|---|---|---|---|---|
| EV-20 | `GET /events/{id}/sessions` | List sessions | Optional | E-13 / public | `200` | 403, 404 |
| EV-21 | `POST /events/{id}/sessions` | Add session | Required | E-15 | `201` | 400, 403, 409 |
| EV-22 | `PATCH /sessions/{sessionId}` | Update session | Required | E-15 | `200` | 400, 403, 404 |
| EV-23 | `DELETE /sessions/{sessionId}` | Remove session | Required | E-15 | `204` | 403, 404 |
| EV-24 | `GET /events/{id}/speakers` | List speakers | Optional | public | `200` | 404 |
| EV-25 | `POST /events/{id}/speakers` | Link/create speaker | Required | E-15 | `201` | 400, 403 |
| EV-26 | `DELETE /events/{id}/speakers/{speakerId}` | Unlink speaker | Required | E-15 | `204` | 403, 404 |
| EV-27 | `GET /events/{id}/assignments` | List staff assignments | Required | E-14 | `200` | 403, 404 |
| EV-28 | `POST /events/{id}/assignments` | Assign staff/verifier | Required | E-14 `[OPEN D-24]` | `201` | 400, 403, 409 |
| EV-29 | `DELETE /events/{id}/assignments/{assignmentId}` | Remove assignment | Required | E-14 | `204` | 403, 404 |
| EV-30 | `GET /events/{id}/announcements` | List announcements | Required | E-13 | `200` | 403, 404 |
| EV-31 | `POST /events/{id}/announcements` | Create announcement | Required | E-16 | `201` | 400, 403 |

Validation highlights:
- Sessions: `endAt > startAt`; both within event window `[OPEN]`; `orderIndex` int.
- Assignments body: `{ userId, assignmentType, permissionsOverride? }`; `assignmentType ∈ {ORGANIZER, PAYMENT_VERIFIER, COMMITTEE_LEAD, COMMITTEE_MEMBER, VOLUNTEER, SCANNER}`; unique per `(event,user,type)` → `409`. Organizer may assign only roles ≤ own (D-24).
- Announcements: `{ title, body }`; recipients limited to event participants.

---

### 6.4 Implementation notes (Prompt 12 — implemented)

| Endpoint | Status | Notes |
|---|---|---|
| `GET /events` | implemented | Public: always `PUBLISHED` + `PUBLIC`. Filters: `q`, `categoryId`, `departmentId`, `startAfter`, `startBefore`, `availability=has_capacity`; sort allow-list; paginated. |
| `GET /events/manage/list` | implemented | Scoped management listing (department ∪ event assignments). **Must be registered before `/:id`.** |
| `GET /events/{id}` | implemented | Public when `PUBLISHED`+`PUBLIC`; otherwise 404 unless in scope. |
| `GET /events/{id}/status-history` | implemented | Paginated; `event:read_dept` **or** `event:read_assigned`. |
| `POST /events` | implemented | Organizer/Dept Admin within own department only; category must be active; slug generated uniquely. |
| `PATCH /events/{id}` | implemented | Editable while `DRAFT`/`REJECTED`/`APPROVED`/`PUBLISHED`; dates/capacity locked once `registeredCount > 0` (`422 event_locked_after_registrations`, D-23). |
| `submit` | implemented | `DRAFT`/`REJECTED` → `SUBMITTED`. |
| `approve`/`reject` | **denied outside Super Admin** | D-5 unresolved — see STATE-TRANSITIONS §1.3.1. |
| `publish` | implemented | Dept Admin/Super Admin; requires title/description/venue and future `endAt`. |
| `cancel` | implemented | Requires reason; `DRAFT`/`SUBMITTED`/`PUBLISHED`. |
| `complete` | implemented | `PUBLISHED` and `now >= endAt`, else `422 event_not_ended`. |
| `archive` | implemented | From `COMPLETED`/`CANCELLED`; terminal. |
| `PATCH /events/{id}/registration-window` | implemented | Only while `PUBLISHED`; keeps `open < close <= startAt`. |
| `GET/POST/PATCH /event-categories` | implemented | Public list; only the six approved categories may be created (banned → `400`). |

Every lifecycle transition writes an `event_status_history` row and an
`audit_logs` entry inside the same transaction.

---

## 7. Registration

### 7.0 Implementation notes (Prompt 13 — implemented)

| Endpoint | Status | Notes |
|---|---|---|
| `POST /events/{eventId}/registrations` | implemented | User derived from token; `userId` in body → 400. Guards: published, window, audience eligibility, capacity (row lock), duplicate (partial unique index), form validation. |
| `GET /events/{eventId}/registrations` | implemented | Staff only; paginated; filters `status`, `paymentStatus`, `q`; service returns 404 when out of scope. |
| `GET /registrations/me` | implemented | Caller's own registrations only. |
| `GET /registrations/{id}` | implemented | Owner or staff-in-scope; others → 404. |
| `GET /registrations/{id}/status-history` | implemented | Paginated, chronological. |
| `POST /registrations/{id}/approve` | implemented | `registration:approve`; cascades to `CONFIRMED` only when payment satisfied. |
| `POST /registrations/{id}/reject` | implemented | Reason required (3–500); decrements `registeredCount`. |
| `POST /registrations/{id}/cancel` | **removed** | No participant cancellation in this version. |
| `POST /registrations/{id}/waitlist` | **removed** | No waiting list in this version. |
| `GET/POST/PATCH/DELETE /events/{eventId}/registration-form-fields` | implemented | Management requires `event:update`; delete blocked when answers exist (`409 field_has_answers`). |

**Mount order matters:** `eventsRouter` is mounted before the event-scoped
registration sub-router so `/events/:id` is not shadowed.

**Status codes:** out-of-scope reads → 404; no capability at all → 403; invalid
form → 422 `invalid_form`; capacity/duplicate → 409; closed window → 422
`registration_closed`; event not published → 422.

## 7.1 Endpoints

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| RG-01 | `POST /events/{eventId}/registrations` | Register (self) | Required | R-01 self | `201` | 400, 403, 409, 422 |
| RG-02 | `GET /events/{eventId}/registrations` | List registrations | Required | R-04 | `200` | 403, 404 |
| RG-03 | `GET /registrations/me` | Own registrations | Required | R-02 self | `200` | 401 |
| RG-04 | `GET /registrations/{id}` | Registration detail | Required | R-02 self / R-04 | `200` | 403, 404 |
| RG-05 | `POST /registrations/{id}/approve` | Approve registration | Required | R-06 | `200` | 403, 409 |
| RG-06 | `POST /registrations/{id}/reject` | Reject registration | Required | R-07 | `200` | 400, 403, 409 |
| RG-07 | `POST /registrations/{id}/waitlist` | Move to waitlist | Required | R-08 `[OPEN D-B]` | `200` | 403, 409, 501 |
| RG-08 | `POST /registrations/{id}/promote` | Promote from waitlist | Required | R-08 `[OPEN D-B]` | `200` | 403, 409, 501 |
| RG-09 | `POST /registrations/{id}/cancel` | Cancel own registration | Required | R-03 self | `200` | 403, 409 |
| RG-10 | `GET /registrations/{id}/status-history` | Status history | Required | R-02 / R-04 | `200` | 403, 404 |
| RG-11 | `POST /registrations/{id}/documents` | Attach required document (self) | Required | R-10 self | `201` | 400, 403, 409 |
| RG-12 | `GET /events/{eventId}/registrations/export` | Export participants | Required | R-09 | `200` file | 403 |
| RG-13 | `GET /events/{eventId}/registration-form-fields` | List form fields | Optional | public / E-13 | `200` | 404 |
| RG-14 | `POST /events/{eventId}/registration-form-fields` | Create field | Required | E-02/E-07 | `201` | 400, 403, 409 |
| RG-15 | `PATCH /registration-form-fields/{fieldId}` | Update field | Required | E-02/E-07 | `200` | 400, 403, 404, 409 |
| RG-16 | `DELETE /registration-form-fields/{fieldId}` | Delete field | Required | E-02/E-07 | `204` | 403, 404, 409 (has answers) |

### 7.2 `POST /events/{eventId}/registrations` — detail (critical)

Request:

```json
{
  "answers": [
    { "formFieldId": "uuid", "value": "Computer Science" },
    { "formFieldId": "uuid", "valueJson": ["AI", "Robotics"] }
  ],
  "documentMediaIds": ["uuid"]
}
```

Headers: `Idempotency-Key: <uuid>` recommended.

Validation & guards `[CONFIRMED]` (all in one transaction):
1. User resolved from token (no `userId` in body).
2. Event `PUBLISHED`; `now ∈ [registrationOpenAt, registrationCloseAt]` else `422 registration_closed`.
3. Audience eligibility (`UNIVERSITY`/`DEPARTMENT`/guests per D-11). Department mismatch → `403`.
4. No existing active registration (partial unique) → `409 duplicate_registration`.
5. Capacity via `SELECT ... FOR UPDATE` + atomic counter; full → `409 capacity_exceeded` (or `WAITLISTED` if enabled, D-B).
6. Answers validated against `registration_form_fields` (required, type, options).
7. Required documents present when a `FILE` field is required → `400`.
8. Initial `status` per `events.requiresApproval` (D-6): `PENDING` if review, else `APPROVED`/`CONFIRMED`.
9. `paymentStatus = WAIVED` (free) or `UNPAID` (paid).
10. Status history row; audit; if becoming `CONFIRMED`, issue ticket in same transaction.

Success `201`:

```json
{
  "success": true,
  "message": "Registration submitted",
  "data": {
    "id": "uuid",
    "eventId": "uuid",
    "status": "PENDING",
    "paymentStatus": "UNPAID",
    "registeredAt": "2026-11-30T09:00:00Z"
  },
  "meta": null
}
```

Errors: `400`, `403`, `404` (event), `409` (`duplicate_registration`/`capacity_exceeded`), `422 registration_closed`, `429`.

### 7.3 Other registration mutations

- `approve`: no body. Guard: `PENDING|WAITLISTED`, `events.requiresApproval`. Effect per [STATE-TRANSITIONS](STATE-TRANSITIONS.md): `PENDING → APPROVED`; may cascade to `CONFIRMED` + ticket if payment satisfied.
- `reject`: `{ "reason": string }` required. Effect: `→ REJECTED`; frees capacity atomically.
- `cancel` (self): `{ "reason"?: string }`. Allowed only while `PENDING|APPROVED|CONFIRMED` and within event cancellation window `[OPEN]`. Effect: `→ CANCELLED`; frees capacity; revokes ticket.
- `waitlist`/`promote`: only if waiting list enabled (D-B) else `501 feature_unavailable`.
- `documents`: `{ "mediaId": "uuid", "documentType"?: string }`; media must be owned, purpose `REGISTRATION_DOCUMENT`.

### 7.4 List & export

- `GET /events/{eventId}/registrations` filters: `status`, `paymentStatus`, `q`; sort allow-list `registeredAt`, `-registeredAt`. Scoped: Organizer needs assignment; Dept Admin own dept.
- `GET /registrations/me` returns caller's registrations with event summary, ticket presence, payment status.
- `GET .../registrations/export?format=csv`: approved fields only; **CSV formula-injection mitigated** (prefix `= + - @ \t \r`); same authz as RG-02; audited.

---

## 8. Manual Payments & Verification

### 8.0 Implementation notes (Prompt 14 — implemented)

Configuration and participant submission are implemented. **Review decisions
(verify/reject/resubmission) are the next prompt** — those endpoints are not
live yet.

| Endpoint | Status | Notes |
|---|---|---|
| `GET /events/{id}/payment-config` | implemented | `payment:configure` or `payment:read_assigned`; 404 when out of scope. |
| `PUT /events/{id}/payment-config` | implemented | Paid event requires `feeAmount > 0`; free requires `0`; BDT only. Setting free converts `UNPAID` registrations to `WAIVED`. |
| `POST /events/{id}/payment-config/method-accounts` | implemented | Upsert per `(config, method)`; methods `BKASH/NAGAD/ROCKET/OTHER_MFS/BANK`. |
| `DELETE /payment-configs/{configId}/method-accounts/{accountId}` | implemented | — |
| `POST /registrations/{id}/payments` | implemented | Owner only; paid event; window open; method enabled; exact amount; proof if required; duplicate reference. |
| `GET /registrations/{id}/payments` | implemented | Owner or staff; full submission history (append-only). |
| `GET /events/{id}/payment-submissions` | implemented | Staff only; paginated. |
| `GET /payment-submissions/{id}` | implemented | Owner or staff. |
| `GET /payment-submissions/{id}/proof` | implemented | Owner or staff; **metadata only, `url: null`** — no public link. Staff access audited. |
| `POST /media/uploads` | implemented | `multipart/form-data` (`file`, `purpose`); JPEG/PNG/WebP/PDF, ≤5MB; stored privately. |

**Substantive status codes:** wrong owner → 404; method not enabled → 422
`payment_method_unavailable`; amount ≠ fee → 422 `amount_mismatch`; window
closed → 422 `payment_window_closed`; proof missing → 422 `proof_required`;
same-reference duplicate → 409 `duplicate_payment_reference`; free event → 422
`not_paid_event`; bad upload → 400.

**Approved decisions honoured, open ones not invented:**
- **D-C (amount):** default **exact match** enforced. Change here if partial
  payments are wanted.
- **D-A (reference dedup scope):** unresolved. Implemented as an **event-wide**
  lookup with **no unique index** (see `payments.reference.js`), so the scope can
  be narrowed later without a wrong schema constraint. Same method+reference in
  the same event → 409; the same reference on a *different* method is flagged in
  the audit log rather than blocked (provider formats differ).
- **D-D (proof required):** per-event `proofRequired` drives it.
- **D-10 (refunds):** not implemented (next prompt).
- Never claims automatic MFS verification; a submission records
  `reviewRequired: true`.

**File storage caveat.** Without Cloudinary credentials (D-I), uploads use a
**local development provider** that writes to a temp directory and returns
`storage: 'local-dev'` with `url: null`. Production refuses this path
(`config/cloudinary.js`). Set `CLOUDINARY_*` to store privately for real.

### 8.1 Endpoints
| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| PY-01 | `GET /events/{eventId}/payment-config` | Read config | Required | P-01 / E-13 | `200` | 403, 404 |
| PY-02 | `PUT /events/{eventId}/payment-config` | Create/replace config | Required | P-01 | `200` | 400, 403 |
| PY-03 | `POST /events/{eventId}/payment-config/method-accounts` | Add receiver account | Required | P-01 | `201` | 400, 403, 409 |
| PY-04 | `PATCH /payment-configs/{configId}/method-accounts/{accountId}` | Update account | Required | P-01 | `200` | 400, 403, 404 |
| PY-05 | `DELETE /payment-configs/{configId}/method-accounts/{accountId}` | Remove account | Required | P-01 | `204` | 403, 404, 409 |
| PY-06 | `POST /registrations/{id}/payments` | Submit payment proof | Required | P-02 self | `201` | 400, 403, 409, 422 |
| PY-07 | `GET /registrations/{id}/payments` | Own/staff submissions | Required | P-03 / P-04 | `200` | 403, 404 |
| PY-08 | `GET /events/{eventId}/payment-submissions` | List event submissions | Required | P-04 | `200` | 403, 404 |
| PY-09 | `GET /payment-submissions/{id}` | Submission detail | Required | P-03 / P-04 | `200` | 403, 404 |
| PY-10 | `GET /payment-submissions/{id}/proof` | Signed proof URL | Required | F-01 | `200` URL | 403, 404 |
| PY-11 | `POST /payment-submissions/{id}/verify` | Verify payment | Required | PV-01 | `200` | 403, 409 |
| PY-11b | `POST /events/{eventId}/payment-submissions/bulk-verify` | Verify many submissions | Required | PV-01 | `200` | 400, 403, 404 |
| PY-12 | `POST /payment-submissions/{id}/reject` | Reject payment | Required | PV-02 | `200` | 400, 403, 409 |
| PY-13 | `POST /payment-submissions/{id}/request-resubmission` | Request resubmission | Required | PV-03 | `200` | 400, 403, 409 |
| PY-14 | `POST /payment-submissions/{id}/notes` | Internal note | Required | PV-04 | `201` | 400, 403 |
| PY-15 | `POST /registrations/{id}/refunds` | Record refund | Required | P-05 `[OPEN D-10]` | `201` | 400, 403, 409 |
| PY-16 | `GET /registrations/{id}/refunds` | List refunds | Required | P-03 / P-04 | `200` | 403, 404 |

### 8.2 `PUT /events/{eventId}/payment-config` — detail

Request:

```json
{
  "isPaid": true,
  "feeAmount": "500.00",
  "currency": "BDT",
  "paymentDeadline": "2026-12-05T23:59:59Z",
  "proofRequired": true,
  "instructions": "Send money to the number below and submit the TrxID + screenshot."
}
```

Validation: `feeAmount >= 0`; if `isPaid=false`, `feeAmount` must be `0`; `currency` fixed `BDT` for MVP; `paymentDeadline` before `startAt` `[OPEN]`; one config per event (upsert).
Effect: setting `isPaid=false` makes future registrations `paymentStatus=WAIVED`; existing `UNPAID` → `WAIVED` `[OPEN — retroactive]`.

### 8.3 `POST /events/{eventId}/payment-config/method-accounts`

Body: `{ "method": "BKASH", "receiverAccount": "018XXXXXXX", "accountType"?: "PERSONAL", "isEnabled": true, "instructions"?: "..." }`.
Validation: `method ∈ {BKASH, NAGAD, ROCKET, OTHER_MFS, BANK}`; unique `(config, method)` → `409`; bank only if enabled `[OPEN D-8]`.

### 8.4 `POST /registrations/{id}/payments` — detail (critical)

Request:

```json
{
  "method": "BKASH",
  "amount": "500.00",
  "senderAccount": "017XXXXXXXX",
  "receiverAccount": "018XXXXXXXX",
  "reference": " 8n7a2bxyz ",
  "paidAt": "2026-11-28T10:30:00Z",
  "proofMediaId": "uuid",
  "note": "Paid from my personal bKash"
}
```

Headers: `Idempotency-Key` recommended.

Validation & guards `[CONFIRMED]`:
1. Registration belongs to caller (self) → else `403`.
2. Event `isPaid`; payment window open (`paymentDeadline`/event start) → else `422 payment_window_closed`.
3. Current `paymentStatus` not `VERIFIED` (or `REFUNDED`) → `409 invalid_transition`.
4. `method` enabled for this event; receiver account exists → `400`.
5. `amount` matches fee per policy (D-C) → else `422`/`400`.
6. `proofMediaId` required if `proofRequired`; must be owned, purpose `PAYMENT_PROOF`, private.
7. Reference normalized (`trim → uppercase → strip spaces/hyphens`); duplicate detection per D-A → `409 duplicate_payment_reference`.
8. Insert submission (append-only); set submission & registration `paymentStatus=SUBMITTED`; audit.

Success `201`:

```json
{
  "success": true,
  "message": "Payment submitted for review",
  "data": {
    "id": "uuid",
    "registrationId": "uuid",
    "status": "SUBMITTED",
    "referenceNormalized": "8N7A2BXYZ",
    "submittedAt": "2026-11-30T09:10:00Z"
  },
  "meta": null
}
```

Errors: `400`, `403`, `404`, `409` (`duplicate_payment_reference`/`invalid_transition`), `422 payment_window_closed`, `429`.

**Never claim automatic MFS verification** anywhere in responses or copy `[CONFIRMED]`.

### 8.5 Verification endpoints — bodies & effects

- `verify` (PV-01): body `{ "note"?: string, "approvePending"?: boolean }`. Guard: caller has `PAYMENT_VERIFIER` on **this** event (`403 not_assigned_verifier` otherwise); submission status `SUBMITTED|UNDER_REVIEW`; amount/ref sanity re-checked. Effect: append `payment_reviews(VERIFY)`, submission & registration `paymentStatus=VERIFIED`, then **re-evaluate confirmation** (see §8.6). Plain verify leaves a `PENDING` registration `PENDING`. With `approvePending: true`, a `PENDING` registration is explicitly approved in the same transaction (history `PENDING → APPROVED`, audit) so the cascade confirms it, issues its ticket, and queues the ticket email. Default `false` preserves the two-stage approval rule.
- `bulk-verify` (PV-01b): body `{ "submissionIds"?: uuid[], "allPending"?: boolean, "note"?: string, "approvePending"?: boolean }` — exactly one of `submissionIds` (up to 500) or `allPending` (every `SUBMITTED`/`UNDER_REVIEW` submission for the event, up to 500). Each item is verified independently with the same rules as PY-11; the response reports `{ total, verified, failed, confirmed, results }` with per-item `{ id, ok, code?, message?, ... }`. Ticket-email processing for a bulk batch is kicked once rather than per item.
- `reject` (PV-02): `{ "reason": string }` required (5–500). Effect: append review, `paymentStatus=REJECTED`; registration unchanged/unconfirmed; new submission allowed later.
- `request-resubmission` (PV-03): `{ "reason": string }` required. Effect: `paymentStatus=RESUBMISSION_REQUIRED`; prior submission/decision preserved.
- `notes` (PV-14): `{ "note": string }`; internal only, never shown to participant.

All verification endpoints: transaction; audit every decision; `403` for non-verifiers; `409 invalid_transition` for wrong state.

### 8.6 Confirmation cascade `[CONFIRMED]`

On `VERIFIED`, in the **same transaction**, evaluate the confirmation predicate (registration `APPROVED` or auto-approved **and** payment `VERIFIED`/`WAIVED`). If satisfied → registration `CONFIRMED` + issue ticket + history + audit. If not (registration still `PENDING`), payment stays `VERIFIED`; confirmation happens later at registration approval. **Neither path confirms on one condition alone.**

### 8.7 Proof access (F-01)

`GET /payment-submissions/{id}/proof`:
- Allowed: owning participant, or staff with `PAYMENT_VERIFIER` on that event, or Super Admin / dept admin per F-01 (D-F).
- Returns `{ "url": "<signed short-lived URL>", "expiresAt": "..." }`. Never a permanent public URL. Staff access audited.

---

## 9. Tickets & Attendance

### 9.0 Implementation notes (Prompt 16/17 — implemented)

| Endpoint | Status | Notes |
|---|---|---|
| `GET /registrations/{id}/ticket` | implemented | Owner only; 409 unless `CONFIRMED`; returns the ticket's fixed signed QR token + `qrPayload`. Re-fetch returns the same token (also identical to the ticket email). |
| `POST /tickets/{ticketId}/reissue` | implemented | Staff with `event:update`; revokes the current ticket and issues a new one, preserving the reissue chain. |
| `POST /events/{id}/attendance/check-in` | implemented | Body `{ token }`. Event-assigned `SCANNER`/`ORGANIZER` only. Atomic one-shot claim. |
| `POST /events/{id}/attendance/manual` | implemented | Body `{ registrationId, reason }`. SCANNER/ORGANIZER only (D-26); audited. |
| `GET /events/{id}/attendance` | implemented | Event staff or department admin; paginated; filter `method`, `q`. |
| `POST /attendance/{id}/corrections` | implemented | Body `{ correctionType: UNDO\|REINSTATE\|EDIT, reason }`; append-only. |
| `GET /attendance/me` | implemented | Caller's own attendance history. |

**Check-in semantics.**

| Condition | Response |
|---|---|
| Unknown token | `404 ticket_invalid` |
| Token belongs to another event | `404` (same as unknown — no disclosure) |
| Ticket revoked | `409 ticket_revoked` |
| Ticket already used | `409 ticket_already_used` |
| Registration not `CONFIRMED` | `409 registration_not_confirmed` |
| Outside start−2h…end, or event not published/completed | `422 checkin_window_closed` / `422 event_not_checkinable` |
| Caller not assigned to this event | `403` |
| Already checked in (manual) | `409 already_checked_in` |

**Concurrency.** The atomic claim signs the scanned token (HMAC + ticket row id/issuedAt) or matches a legacy `token_hash`, then `UPDATE tickets SET used_at=now(), used_by=$staff WHERE id=$ticketId AND issued_at=$issuedAt AND used_at IS NULL AND status='ACTIVE' AND event_id=$event RETURNING …` plus unique `attendance_records.registration_id`. Verified with a 6-way concurrent scan: exactly one success.

**Scanner response minimization.** Only `attendanceId, registrationId,
participantName, eventId, method, checkedInAt, status`.

**Corrections.** `UNDO` deletes the attendance record and resets the ticket's
`used_at`/`used_by`; the correction row survives (nullable FK + snapshot fields),
and the participant may be checked in again.

### 9.1 Endpoints

Attendance check-in endpoints are **Prompt 17** and are not implemented yet.

| Endpoint | Status | Notes |
|---|---|---|
| `GET /registrations/{id}/ticket` | implemented | Owner only; 409 unless `CONFIRMED`; returns the fixed signed QR token + `qrPayload` (identical). Re-fetch never changes it. |
| `POST /tickets/{ticketId}/reissue` | implemented | Staff with `event:update`; revokes the current ticket and issues a new one, preserving the reissue chain. |

**Payload safety.** The QR payload is a signed token bound to the ticket row
(`t1.<ticketId>.<issuedAtMs>.<hmac>`). It carries no student id, phone, email,
event title, fee, or payment data, and the student cannot alter it. The same
fixed token is rendered in the app, web, and ticket email. A random
`token_hash` is retained as a legacy check-in backstop and never appears in a
response. Tests assert the payload matches no PII pattern, cannot be tampered
with, is stable across fetches, matches the email derivation, and that
responses contain neither `tokenHash` nor personal data.

**Issuance rule.** Tickets are issued only when a registration becomes
`CONFIRMED`, inside the same transaction. Free auto-approved registrations,
staff approvals with satisfied payment, and payment-verification cascades all
issue a ticket. `PENDING`/`REJECTED`/cancelled registrations get none.

**Status codes:** unconfirmed → `409 registration_not_confirmed`; non-owner →
`404`; non-staff reissue → `403`; revoked reissue → `409 ticket_revoked`.

### 9.1 Endpoints

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| TK-01 | `GET /registrations/{id}/ticket` | View own ticket/QR | Required | A-01 self | `200` | 403, 404, 409 (not confirmed) |
| TK-02 | `POST /tickets/{ticketId}/reissue` | Reissue ticket | Required | E-14/E-13 | `201` | 403, 404, 409 |
| AT-01 | `POST /events/{eventId}/attendance/check-in` | QR check-in | Required | A-02 | `200` | 400, 403, 404, 409 |
| AT-02 | `POST /events/{eventId}/attendance/manual` | Manual check-in | Required | A-03 `[OPEN D-26]` | `201` | 400, 403, 409 |
| AT-03 | `GET /events/{eventId}/attendance` | Attendance list | Required | A-05 | `200` | 403, 404 |
| AT-04 | `POST /attendance/{id}/corrections` | Correct attendance | Required | A-04 | `201` | 400, 403, 404, 409 |
| AT-05 | `GET /attendance/me` | Own attendance history | Required | A-01 self | `200` | 401 |

### 9.2 `GET /registrations/{id}/ticket` — detail

- Guard: caller owns registration; registration `CONFIRMED`; ticket `ACTIVE`.
- Returns the fixed signed token (same value on every fetch and in the ticket email) and `qrPayload`; never `token_hash`.
- `409` if registration not confirmed; `404` if no ticket.

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "ticketId": "uuid",
    "eventId": "uuid",
    "status": "ACTIVE",
    "token": "t1.<ticketId>.<issuedAtMs>.<hmac>",
    "qrPayload": "t1.<ticketId>.<issuedAtMs>.<hmac>",
    "issuedAt": "2026-11-30T09:20:00Z"
  },
  "meta": null
}
```

### 9.3 `POST /events/{eventId}/attendance/check-in` — detail (critical)

Request: `{ "token": "t1.<ticketId>.<issuedAtMs>.<hmac>" }`.
Guards `[CONFIRMED]`:
1. Caller is `SCANNER`/`ORGANIZER` **assigned to this event** (A-02) → else `403`.
2. Verify the signed token (or legacy sha256 hash) → resolve ticket. Not found / bad signature → `404 ticket_invalid`.
3. `ticket.event_id === path eventId` → else `404` (no disclosure).
4. Ticket `ACTIVE` → else `409 ticket_revoked|ticket_already_used`.
5. Registration `CONFIRMED` → else `409 invalid_transition`.
6. Check-in window open `[OPEN]` (event start ± window).
7. Atomic claim by `id` + `issued_at` (or legacy `token_hash`) with `used_at IS NULL`; zero rows → `409 ticket_already_used`.
8. Insert `attendance_records` (unique `registration_id`); audit.

Success `200` (minimal data — no PII beyond name/status):

```json
{
  "success": true,
  "message": "Checked in",
  "data": {
    "attendanceId": "uuid",
    "registrationId": "uuid",
    "participantName": "A. Rahman",
    "eventId": "uuid",
    "method": "QR",
    "checkedInAt": "2026-12-10T09:05:00Z"
  },
  "meta": null
}
```

Errors: `400`, `403`, `404 ticket_invalid`, `409` (`ticket_already_used`/`ticket_revoked`/`wrong_event`/`invalid_transition`).

### 9.4 Manual check-in (AT-02)

Body `{ "registrationId": "uuid", "reason": "string" }`. Same authorization (A-03, D-26); requires a reason; audited; same duplicate prevention (unique attendance). Committee/volunteer denied unless `SCANNER` assignment and D-26 approved.

### 9.5 Corrections (AT-04)

Body `{ "correctionType": "UNDO" | "REINSTATE" | "EDIT", "reason": "string" }`. Append-only to `attendance_corrections`; never overwrite. `UNDO` clears attendance + may reset ticket used state per policy `[OPEN]`; audited.

---

## 10. Committees & Tasks

### 10.0 Implementation notes (Prompt 18 — implemented)

| Endpoint | Status | Notes |
|---|---|---|
| `GET /events/{id}/committees` | implemented | Managers see all committees; a member sees only committees they belong to. |
| `POST /events/{id}/committees` | implemented | Requires `committee:manage` at event/department scope. Type restricted to the approved list. |
| `GET /committees/{id}` | implemented | Managers, or members of that committee. |
| `PATCH/DELETE /committees/{id}` | implemented | `committee:manage` (event/department). |
| `POST /committees/{id}/members` | implemented | Lead/member assignment; audited. Duplicate → `409`. |
| `DELETE /committees/{id}/members/{userId}` | implemented | Removal audited (before-state recorded). |
| `GET /committees/me` | implemented | The caller's committees with their role. |
| `GET /committees/{id}/tasks` | implemented | Members/managers; paginated; filters `status`, `assigneeId`, `q`. |
| `POST /committees/{id}/tasks` | implemented | Committee lead **or** event/department task manager. Assignee must be a member (`409 assignee_not_member`). |
| `PATCH /tasks/{id}` | implemented | Lead/manager: any field. **Plain member: only `status` and `notes`, only on their own task** (`403` otherwise). |
| `DELETE /tasks/{id}` | implemented | Lead/manager only. |

**Least privilege.** Committee membership never grants event administration: a
member cannot edit the event, approve registrations, or verify payments (asserted
by test). `committee:manage` and `committee:manage_tasks` come only from
event/department grants, never from membership.

**Committee-level scoping.** The catalog grants committee powers at *event*
scope, so `committee:read_assigned` alone would expose every committee in the
event. The service adds a committee-level check: non-managers read only
committees they belong to.

**Audited actions.** `committee.create`, `committee.update`, `committee.delete`,
`committee.member.add`, `committee.member.remove`, `committee.task.create`,
`committee.task.update`, `committee.task.delete`.

**Cross-event denial.** Staff on event A cannot read, manage, or touch event B's
committees or tasks.

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| CM-01 | `GET /events/{eventId}/committees` | List committees | Required | C-03 | `200` | 403, 404 |
| CM-02 | `POST /events/{eventId}/committees` | Create committee | Required | C-01 | `201` | 400, 403, 409 |
| CM-03 | `PATCH /committees/{id}` | Update committee | Required | C-01 | `200` | 400, 403, 404 |
| CM-04 | `DELETE /committees/{id}` | Delete committee | Required | C-01 | `204` | 403, 404, 409 |
| CM-05 | `GET /committees/{id}/members` | List members | Required | C-03 | `200` | 403, 404 |
| CM-06 | `POST /committees/{id}/members` | Add member/lead | Required | C-02 | `201` | 400, 403, 409 |
| CM-07 | `DELETE /committees/{id}/members/{userId}` | Remove member | Required | C-02 | `204` | 403, 404 |
| CM-08 | `GET /committees/{id}/tasks` | List tasks | Required | C-03 | `200` | 403, 404 |
| CM-09 | `POST /committees/{id}/tasks` | Create task | Required | C-04 | `201` | 400, 403 |
| CM-10 | `PATCH /tasks/{id}` | Update task (incl. own) | Required | C-05 / C-06 | `200` | 400, 403, 404 |
| CM-11 | `GET /committees/me` | My committees/tasks | Required | C-03 self | `200` | 401 |

Validation:
- Committee `type` ∈ the approved committee type list; unique display not required.
- Members body `{ userId, roleInCommittee: "LEAD"|"MEMBER" }`; unique `(committee,user)` → `409`.
- Task body `{ title, description?, assigneeId?, dueAt?, status? }`; status ∈ `TODO|IN_PROGRESS|BLOCKED|DONE`.
- `PATCH /tasks/{id}`: a plain member may update **only** their assigned task's `status`/`notes` (C-05); other fields require C-06.

Committee membership never grants event admin `[CONFIRMED]`.

## 11. Department Tour Foundation

### 11.0 Implementation notes (Prompt 19 — implemented)

A tour is an **extension of an existing event** in the `Department Tour`
category. Registration, payment configuration, tickets, and attendance are
**reused unchanged** from the event modules — this module only stores
tour-specific data. No registration/payment logic is duplicated.

| Endpoint | Status | Notes |
|---|---|---|
| `GET /events/{id}/tour` | implemented | Tour details, itinerary, groups. Event read scope; supervisor contact is operational data. |
| `PUT /events/{id}/tour` | implemented | Upsert (one per event). `event:update` scope. Requires the event's category to be `department-tour` (`422 not_a_tour_event`). |
| `POST /events/{id}/tour/itinerary` | implemented | Activity, optional location, optional time, order index. |
| `DELETE /events/{id}/tour/itinerary/{itemId}` | implemented | — |
| `POST /events/{id}/tour/groups` | implemented | Name, capacity, vehicle info (basic transport data). |
| `DELETE /events/{id}/tour/groups/{groupId}` | implemented | — |

**Tour dates** are the parent event's `startAt`/`endAt` — not duplicated.

**Consent** is a per-tour flag (`consentRequired`); the consent *document upload*
reuses the shared media + registration-document path.

**MVP scope boundary (documented while implementing):**

| Item | MVP | Post-MVP |
|---|---|---|
| Destination, description | ✅ | — |
| Itinerary items | ✅ | — |
| Consent requirement flag | ✅ | — |
| Single primary supervisor + contact | ✅ (schema has one pair) | Multiple supervisors |
| Groups + vehicle info + capacity | ✅ (basic) | — |
| Per-participant group membership | ❌ | ✅ (`tour_group_members`) |
| **Seat allocation** | ❌ | ✅ per §11.2 |
| Tour announcements | ✅ via shared event announcements | — |

Seat allocation and group-membership assignment are **not implemented** — they
require new tables and were explicitly deferred by `PROJECT_CONTEXT.md` §11.2.

## 12. Notifications & Announcements

### 12.0 Implementation notes (Prompt 20 — implemented)

In-app notifications + Expo push fan-out. `notify()` writes rows with
`createManyAndReturn` and, outside tests, fire-and-forgets `dispatchPush()` to
all registered devices through the Expo Push API (batched 100 at a time,
optional `EXPO_ACCESS_TOKEN`). Unregistered tokens (`DeviceNotRegistered` /
`MismatchSenderId`) are deleted automatically. Failures are logged and never
propagate into business workflows.

| Endpoint | Status | Notes |
|---|---|---|
| `GET /notifications` | implemented | Caller's own only; paginated; filters `read`, `type`; `meta.unread` count. |
| `PATCH /notifications/{id}/read` | implemented | Owner only; another user's notification → `404` (no disclosure). |
| `POST /notifications/read-all` | implemented | Marks the caller's unread notifications read. |
| `POST /notifications/push-tokens` | implemented | Authenticated; upserts `{ token, platform, deviceId?, appVersion? }` for the caller (reassigns a token that changes accounts). |
| `DELETE /notifications/push-tokens` | implemented | Authenticated; body `{ token }`; removes only the caller's token (204 even if not found). |
| `GET /events/{id}/announcements` | implemented | Event staff (event scope) or a participant of that event. |
| `POST /events/{id}/announcements` | implemented | `event:update` scope; notifies **confirmed** registrants in-app (and push). |

**Recipient authorization.** Notifications are strictly per-user: the list
query is filtered by `userId`, and marking another user's notification read
returns `404` rather than `403` so existence is not leaked. Tested.

**Emitted automatically (after commit):**

| Trigger | Type |
|---|---|
| Registration approved / rejected | `REGISTRATION_STATUS` |
| Payment verified / rejected / resubmission requested | `PAYMENT_STATUS` |
| Announcement posted | `EVENT_ANNOUNCEMENT` (confirmed registrants) |
| Public event published for the first time | `EVENT_PUBLISHED` (active students; only the event's department unless the audience is `UNIVERSITY`) |
| Time or venue changed on a live event, or on its next publish after re-approval | `EVENT_UPDATE` (active registrations) |
| 24 hours and 1 hour before the start, checked every minute | `EVENT_REMINDER` (registrants confirmed before that moment; once each) |

**Correctness independence (requirement).** `notify()` never throws: every
failure is logged and swallowed, and emission happens **after** the business
transaction commits, never inside it. Registration, payment, and attendance
success cannot depend on notification delivery. Verified by a test that calls
the notifier with an invalid recipient (FK violation) and asserts it returns
`delivered: 0` without throwing, plus an approval test that still succeeds.

**No admin cross-user read endpoint** is exposed. The only cross-user
notification path is posting an announcement, which targets confirmed
registrants of that specific event.

---

## 13. Reports & Dashboard

### 13.0 Implementation notes (Prompt 21 — implemented)

All reports require staff-level grants on the event (or its department):
`report:read_assigned` / `report:read_dept` or the underlying domain
permissions. Reports never widen visibility — a participant can browse the
event but cannot read aggregates about other people.

| Endpoint | Status | Notes |
|---|---|---|
| `GET /events/{id}/reports/summary` | implemented | Registration counts by status (alias of `registrations`). |
| `GET /events/{id}/reports/registrations` | implemented | `{ total, byStatus{...}, capacity, registeredCount }` — all seven statuses present even at zero. |
| `GET /events/{id}/reports/participants` | implemented | Paginated; approved fields only: `studentName, studentId, status, paymentStatus, registeredAt`. |
| `GET /events/{id}/reports/payments` | implemented | Submission counts by status, review decisions, verified amount. No references or proofs. |
| `GET /events/{id}/reports/attendance` | implemented | Attended vs confirmed, attendance %, split by QR/MANUAL. |
| `GET /events/{id}/reports/committees` | implemented | Committees count and task counts by status. |
| `GET /events/{id}/reports/participants.csv` | implemented | CSV export with the same authorization; audited. |
| `GET /events/{id}/reports/{summary,attendance,participants,payments}.pdf` | implemented | PDF download, audited. `summary`/`attendance`: `report:export`; `participants`: `report:export` or `registration:export`; `payments`: `payment:read_assigned`. Attendance lists check-in date and time. Up to 3 000 rows. |

**Pagination.** List-style report data is paginated (`page`, `limit`, `meta`);
aggregate summaries are returned whole.

**Approved fields only.** The participant report omits phone, email, payment
references, proof links, and any internal notes. Verified by a test that asserts
the exact key set and that the body contains none of those strings.

**Spreadsheet formula injection.** Every CSV cell — headers included — is
neutralised: a value beginning with `=` `+` `-` `@` tab or CR is prefixed with a
single quote, and cells containing delimiters/quotes/newlines are quoted with
escaped inner quotes (`src/utils/csv.js`). Tested with `=HYPERLINK(...)`,
`=cmd|...`, `+1`, `-2`, `@SUM(...)`, and `=1+1` as a student ID.

**Export safety.** `Content-Disposition` filenames are sanitized (no path
separators or header-injectable characters), `X-Content-Type-Options: nosniff`,
and each export writes an `report.export` audit row with actor and row count.

**Export authorization.** `report:export` is required in addition to the read
grant; exports of another department's event are denied.

---

## 14. Media

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| RP-01 | `GET /dashboard` | Role-specific summary | Required | RP-01/02/03 | `200` | 403 |
| RP-02 | `GET /events/{eventId}/reports/summary` | Event summary | Required | RP-01 | `200` | 403, 404 |
| RP-03 | `GET /events/{eventId}/reports/registrations` | Registration counts by status | Required | RP-01 | `200` | 403, 404 |
| RP-04 | `GET /events/{eventId}/reports/payments` | Payment/verification summary | Required | RP-01 | `200` | 403, 404 |
| RP-05 | `GET /events/{eventId}/reports/attendance` | Attendance summary | Required | RP-01 | `200` | 403, 404 |
| RP-06 | `GET /departments/{id}/reports/summary` | Department report | Required | RP-02 | `200` | 403, 404 |
| RP-07 | `GET /reports/institution` | Institution report | Required | RP-03 | `200` | 403 |

Rules `[CONFIRMED]`: reports are computed from authorized data only and never leak across departments/events. Exports inherit the same permissions as reads and are audited (RP-04). Pagination on list-style report data; aggregates returned whole.

`GET /dashboard` returns different payloads by role (student: upcoming events, registrations, payment status, tickets; organizer: assigned events, pending reviews, attendance; dept admin: department aggregates; super admin: institution metrics) `[CONFIRMED §5.17]`.

---

## 12. Media

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| MD-01 | `POST /media/uploads` | Upload file, returns media id | Required | F-03 | `201` | 400, 413, 415 |
| MD-02 | `GET /media/{id}` | Access private media (signed) | Required | F-01/F-02 | `200` URL/stream | 403, 404 |

Upload: `multipart/form-data` with `file` + `purpose`. Validation: MIME + extension allow-list, size cap `[OPEN — cap]`, purpose ∈ enum; server-generated Cloudinary path; `isPrivate=true` for proofs/docs. Returns `{ mediaId, purpose, bytes }`.
`GET /media/{id}` enforces owner-or-authorized-staff; returns a short-lived signed URL; never a permanent public link.

---

## 13. Notifications

| ID | Method & path | Purpose | Auth | Permission / scope | Success | Key errors |
|---|---|---|---|---|---|---|
| NT-01 | `GET /notifications` | List own notifications | Required | self | `200` | 401 |
| NT-02 | `PATCH /notifications/{id}/read` | Mark read | Required | self | `200` | 403, 404 |
| NT-03 | `POST /notifications/read-all` | Mark all read | Required | self | `204` | 401 |
| NT-04 | `POST /notifications/push-tokens` | Register Expo push token | Required | self | `200` | 400, 401 |
| NT-05 | `DELETE /notifications/push-tokens` | Unregister Expo push token | Required | self | `204` | 400, 401 |

Only the recipient may read/mark their notifications or manage their own push tokens. Pagination `page/limit`; filter `read=true|false`.

---

## 14. Health & Docs

| ID | Method & path | Purpose | Auth | Success |
|---|---|---|---|---|
| SYS-01 | `GET /health` | Liveness/readiness | Public | `200` `{ "status": "ok", "db": "up" }` |
| SYS-02 | `GET /docs` | Swagger UI (OpenAPI) | Public/dev | `200` |

`GET /health` must not expose secrets or detailed internals in production.

---

## 15. Cross-Cutting: Transactions & Idempotency

| Workflow | Transaction boundary | Idempotency mechanism | Endpoint |
|---|---|---|---|
| Register | event lock + counter + insert + history (+ticket) | partial unique `(event,user)` active; `Idempotency-Key` | RG-01 |
| Approve registration | status + history (+confirmation cascade + ticket) | state guard (`409 invalid_transition`) | RG-05 |
| Submit payment | validate + insert submission + status | unique `(method, reference_normalized)`; `Idempotency-Key` | PY-06 |
| Verify payment | review row + status + confirmation cascade + ticket | verifier assignment + state guard | PY-11 |
| Check-in | atomic ticket update + attendance insert | `UPDATE ... WHERE used_at IS NULL RETURNING` + unique attendance | AT-01 |
| Reissue ticket | revoke old + create new | unique live ticket per registration | TK-02 |

**Retry semantics:** safe-retry (same key/payload) returns the original result; conflicting payload → `409`. All mutations are retried safely against the unique constraints; a unique violation is mapped to the specific `409` code, never a 500.

---

## 16. Open Contract Decisions

**Do not invent these; the surface changes once decided.**

| Ref | Decision | Endpoints affected |
|---|---|---|
| O-01 (=D-1) | Public signup endpoint exists? | AU-* (register endpoint absent/present) |
| O-02 (=D-2) | Login identifier(s) | AU-01 |
| O-03 (=D-3) | Email/SMS available? | AU-06, AU-07, notifications |
| O-05 | Internal event listing `scope=mine/department` shape | EV-01 |
| O-06 (=D-5) | Approver role / mandatory approval | EV-12–EV-15 |
| O-07 (=D-6) | Auto vs reviewed registration | RG-01, RG-05/06 |
| O-08 | Capacity `0`/`null` = unlimited? | EV-10, RG-01 |
| O-09 (=D-8/D-D) | Per-event methods + proof requirement | PY-02, PY-03, PY-06 |
| O-10 (=D-A) | Payment-reference dedup scope | PY-06 |
| O-11 (=D-C) | Amount tolerance | PY-06 |
| O-12 | Refresh token transport (cookie vs body) | AU-02, AU-03 |
| O-13 (=D-B) | Waiting list in MVP | RG-07, RG-08 |
| O-14 (=D-11) | Guest registration | RG-01 |
| O-15 (=D-12) | Per-session attendance | AT-01, AT-03 |
| O-16 | Check-in window before/after event | AT-01 |
| O-17 | Cancellation window rules | RG-09 |
| O-18 | File size caps / allowed MIME lists | MD-01 |
| O-19 (=D-10) | Refund fields/statuses | PY-15 |
| O-20 | CSV export column set | RG-12, RP-04 |

---

## 17. Review Gate

This contract is a **proposal**. Before Prompt 06 (implementation):

1. Product owner approves or amends every `[OPEN]` decision in §16.
2. Permission IDs (§5 of ROLE-PERMISSIONS) and this contract's `Permission` columns are reconciled.
3. State transitions in [STATE-TRANSITIONS.md](STATE-TRANSITIONS.md) are approved — they define the server's legal moves.
4. Only then are endpoints implemented, in the order of [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md).

**No endpoint is implemented until this gate passes.**

---

## 18. Additions — 2026-12-14

These endpoints are implemented; `src/docs/openapi.js` is the machine-readable
contract and `tests/openapi.test.js` enforces it.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/events/{id}/hod-approve` | `event:hod_approve` | HOD first stage; actor ≠ creator |
| POST | `/events/{id}/hod-reject` | `event:hod_reject` | Reason required; actor ≠ creator |
| POST | `/events/{id}/approve` \| `/reject` | `event:approve` \| `event:reject` | Final Super-Admin stage |
| PATCH | `/events/{eventId}/assignments/{assignmentId}` | `event:assign_staff` | Change role source / permissions |
| GET | `/events/{eventId}/assignments/history` | `event:assign_staff` | Append-only team history |
| GET | `/events/{eventId}/assignable-users` | `event:assign_staff` | `q`, `role`, `departmentId`; ACTIVE only |
| GET/POST | `/events/{eventId}/event-roles` | `event:assign_staff` | Per-event custom roles |
| DELETE | `/events/{eventId}/event-roles/{roleId}` | `event:assign_staff` | `409 role_in_use` if assigned |
| GET | `/events/{eventId}/certificates/eligible` | `certificate:issue` | `alreadyIssued` flag |
| POST | `/events/{eventId}/certificates/bulk` | `certificate:issue` | Idempotent bulk issuance |
| GET | `/events/{eventId}/email-deliveries` | `report:read_assigned` \| `event:update` | Masked recipients; no payload |

**Assignment body**

```json
{
  "userId": "<uuid>",
  "assignmentType": "REGISTRATION_MANAGER",
  "permissions": ["registration:read_assigned"]
}
```

Exactly one of `assignmentType` / `customRoleId` is required. A non-Super-Admin
may only grant permissions they hold (`403 permission_escalation`). Assignments
remain scoped to the single event.

**Event flags** added to create/update bodies: `facultyRegistrationEnabled`,
`studentsMustRegister`, `attendanceMandatory`.
