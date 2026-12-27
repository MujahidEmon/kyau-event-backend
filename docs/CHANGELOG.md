# Changelog

All notable changes to the KYAU Event Management backend. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); this project does not yet use
semantic versioning tags.

`PROJECT_CONTEXT.md` remains the product source of truth. `docs/HANDOVER.md`
describes what is implemented today; this file records when it changed.

---

## [Unreleased]

### 2026-12-27 — New event, change and reminder notices

- Students are notified when a public event is first published, when the time or
  venue of an event they registered for changes, and 24 hours and 1 hour before it
  starts. No schema or environment change.

### 2026-12-24 — Real accounts seed

- `npm run seed:people` creates the accounts listed in `prisma/seed-data/people.json`
  (git-ignored) with a random password each. Existing accounts are never changed.

### 2026-12-24 — Super Admin reviews only; venue booker; PDF reports

- On an event somebody else created, a Super Admin can read, approve and reject
  (reason required) but not edit, cancel or run it: `403 super_admin_review_only`.
  Events they created themselves are unchanged, and another role or an event
  assignment still counts. This overrides the Super Admin column in
  `ROLE-PERMISSIONS.md` §5.
- `GET /auth/me`: for a Super Admin, `scopes.global` no longer contains `*`, and
  `scopes.events` lists their own events. `permissions` is unchanged.
- `GET /venues/{id}/schedule` adds `bookedBy` for people who can create events.
- New PDF reports: `/events/{id}/reports/{summary,attendance,participants,payments}.pdf`.

### 2026-12-23 — pre-launch fixes; no waiting list, self-cancellation or refunds

This entry overrides older documents that describe the features below.

**Not in this version**
- Waiting list: `POST /registrations/{id}/waitlist` and `registration:waitlist` are
  removed, `allowWaitlist` is accepted but always `false`, and a full event returns
  `409 capacity_exceeded`. Staff can still approve or reject old WAITLISTED rows.
- Participants cannot cancel: `POST /registrations/{id}/cancel` and
  `registration:cancel_self` are removed. Staff can still cancel a whole event.
- No refunds: a registration whose payment is VERIFIED cannot be rejected
  (`409 payment_already_verified`). Unpaid APPROVED registrations now can be.

**Clients must now send**
- `currentPassword` with `PATCH /users/me` when the email changes.
- `reference` (TrxID) with every payment; `paymentInfo` alone is refused.
- `consentAccepted: true` when registering for a tour with `consentRequired`.

**Fixed**
- Client IPs behind Render/Cloudflare (`TRUST_PROXY`), rate limits per verified user,
  and a Redis limiter store that is really used when `REDIS_URL` is set.
- Approval: faculty edits during the Super Admin stage return to the HOD; departments
  without an active HOD skip that stage.
- PRIVATE and DEPARTMENT_AND_GUESTS events are enforced at registration.
- Nobody can review their own payment.
- Deadline and capacity (never below seats taken) stay editable after registrations.
- A refresh token may be retried for 60 seconds after rotation; later reuse still
  revokes the session family.
- Certificates: Bangla text, QR/email links to the web page, in-app notice, revoked
  when attendance is undone, `409` instead of `500` on a repeated reissue.
- CSV export covers up to 10,000 participants instead of 100.
- Feedback summary includes anonymous comments; a used form can be opened or closed.
- Uploads are checked by content; reviewers can open registration documents.
- Volunteer coordinators no longer see other people's email and phone.
- Reissued tickets are emailed; bulk certificates send in one pass.
- Bad ids, malformed URLs and similar client mistakes return 4xx instead of 500.
- Tests can no longer read real database, email or storage settings from `.env`.

### 2026-12-23 — fixed ticket QR shared by app and email

- `GET /registrations/{id}/ticket` no longer rotates the token per fetch. All
  surfaces (mobile app, web, ticket email, and email preview) render the same
  deterministic HMAC-signed token bound to the ticket row (`t1.<ticketId>.<issuedAtMs>.<hmac>`).
  A participant cannot change the QR; staff reissue/revoke still invalidates it.
- Check-in verifies the signed token and ticket row (`id` + `issued_at`) while
  retaining the legacy `token_hash` path as a backstop.
- Mobile tickets screen: removed the “Refresh QR code” action and rotating-QR
  copy; web/mobile ticket copy now states the QR matches the email.

### 2026-12-23 — payment verification UX: confirm-on-verify + bulk verify

- `POST /payment-submissions/{id}/verify` accepts optional `approvePending`.
  With `approvePending: true`, a still-`PENDING` registration is explicitly
  approved in the same transaction, so the confirmation cascade issues the
  ticket and queues its email. Plain verify (default) still leaves `PENDING`
  untouched (two-stage rule preserved; both paths tested).
- New `POST /events/{eventId}/payment-submissions/bulk-verify`: verifies
  explicit `submissionIds` or `allPending` (up to 500) for an event with the
  same per-item rules, returning `{ total, verified, failed, confirmed, results }`.
  Ticket-email outbox processing is kicked once per batch rather than per item.
- `GET /events/{eventId}/payment-submissions` now includes the registration
  `status` and `paymentStatus` so verifier queues can show approval state.
- Web and mobile verifier UIs expose "Verify & approve", Send Ticket after
  verification, row-level Send Ticket on confirmed+verified rows, search on the
  web queue, 50-row pages, row selection, bulk verify, and next/previous
  submission navigation.

### 2026-12-14 — departments seed

Seeded the ten academic departments with stable codes: `ENG`, `CSE`, `BBA`,
`PHR`, `BBT`, `MIC`, `EEE`, `LAW`, `MTE`, `ICT`. Idempotent (`upsert` by code);
re-running `npm run prisma:seed` is safe.

### 2026-12-14 — two-stage approval, event RBAC expansion, email, certificates

**Approval.** Two-stage workflow: FACULTY/FACULTY_STAFF-created events submit to
`PENDING_HOD_APPROVAL`; the department HOD reviews (`POST /events/{id}/hod-approve`
and `/hod-reject`); the final Super Admin approves/rejects. HOD-created events go
straight to final approval; Super-Admin-created events auto-approve on submit.
Self-approval is forbidden (`403 self_approval_forbidden`). Approval history now
records `reviewerAuthority`, `stage`, and `decision`. Critical post-approval edits
re-open approval (`REAPPROVAL_REQUIRED`). D-5 superseded.

**Roles.** Additive role vocabulary: `FACULTY` and `FACULTY_STAFF` seeded;
`ORGANIZER` retained as a legacy FACULTY alias; HOD remains the department-scoped
`DEPT_ADMIN` with `event:hod_approve` / `event:hod_reject`.

**Event team.** New per-event roles (`EVENT_ORGANIZER`, `ATTENDANCE_SCANNER`,
`REGISTRATION_MANAGER`, `FOOD_MANAGER`, `FINANCE_MANAGER`, `CERTIFICATE_MANAGER`,
`VOLUNTEER_COORDINATOR`, `EVENT_STAFF`), custom event roles with permission sets,
permission overrides, escalation guard (`permission_escalation`), assignment
history, and assignable-user search (`name`/`studentId`/`employeeId`/`email`,
role/department filters). `users.employee_id` added.

**Event flags.** `facultyRegistrationEnabled`, `studentsMustRegister`,
`attendanceMandatory`; faculty registration is rejected when disabled
(`faculty_registration_disabled`).

**Email.** Resend-backed `email_outbox` with retry/backoff, delivery status,
`dedupeKey`, ticket QR emails and certificate-issued emails. No API key →
`SKIPPED` + log; email never blocks a workflow. `GET /events/{id}/email-deliveries`
(masked recipients).

**Certificates.** `@react-pdf/renderer` + `qrcode` branded certificate (logo,
signature placeholders, verification QR), eligibility roster, idempotent bulk
issuance. Public verification unchanged (safe fields only).

**Schema** (`prisma/migrations/20261214120000_approval_rbac_email_certificates`)

- `EventStatus` += `PENDING_HOD_APPROVAL`, `PENDING_SUPER_ADMIN_APPROVAL`;
  `AssignmentType` += the eight event roles; new `EmailStatus`.
- `events` += `faculty_registration_enabled`, `students_must_register`,
  `attendance_mandatory`; `users` += `employee_id`.
- `event_status_history` += `reviewer_authority`, `stage`, `decision`.
- `event_assignments` += `custom_role_id`, `updated_at` (and `assignment_type`
  became nullable); new `event_custom_roles`, `event_assignment_history`,
  `email_outbox`; CHECK exactly-one-role-source; partial unique custom-role guard.

**API**

| Method | Path | Guard |
|---|---|---|
| POST | `/events/{id}/hod-approve` \| `/hod-reject` | `event:hod_approve` / `event:hod_reject` |
| PATCH | `/events/{eventId}/assignments/{assignmentId}` | `event:assign_staff` |
| GET | `/events/{eventId}/assignments/history` | `event:assign_staff` |
| GET | `/events/{eventId}/assignable-users` | `event:assign_staff` |
| GET/POST/DELETE | `/events/{eventId}/event-roles[/{roleId}]` | `event:assign_staff` |
| GET | `/events/{eventId}/certificates/eligible` | `certificate:issue` |
| POST | `/events/{eventId}/certificates/bulk` | `certificate:issue` |
| GET | `/events/{eventId}/email-deliveries` | `report:read_assigned` \| `event:update` |

**Tests.** New `approval-workflow`, `assignments`, `certificates` integration
suites and `email.unit`; existing event/unit expectations updated. Full suite
against local PostgreSQL: **44 files, 620 tests passing** (`./scripts/test-with-db.ps1`).

### Added — venue & room allocation

A bookable room catalogue plus a request/approval workflow. A Head of Department
requests a room for a department event; a Super Admin approves or rejects it;
only an approved allocation renders as **booked** in both clients. Overlapping
approved bookings are impossible — guarded by a PostgreSQL exclusion constraint.

**Schema** (`prisma/migrations/20261208120000_venues_room_allocation`)

- `venues` — manual catalogue (`name`, `location`, optional `capacity`, optional
  `department_id` where `NULL` = university-wide, `status`).
- `venue_allocations` — request lifecycle (`PENDING` / `APPROVED` / `REJECTED` /
  `CANCELLED`), booking window, requester, reviewer.
- `events.venue_id` FK (nullable); the free-text `events.venue` is retained as a
  fallback for off-campus locations.
- Constraints: partial unique `(event_id, venue_id)` for live requests; exclusion
  constraint `venue_allocations_no_overlap` (btree_gist) preventing overlapping
  approved bookings; `CHECK(end_at > start_at)`; positive-capacity check.

**Permissions** (`venue:*`) — `read` (all), `request`/`cancel` (DEPT_ADMIN,
department scope), `read_allocations` (DEPT_ADMIN + ORGANIZER), `manage` and
`approve` (SUPER_ADMIN only). Documented in `docs/ROLE-PERMISSIONS.md` §3.2.

**API**

| Method | Path | Guard |
|---|---|---|
| GET | `/venues` | `venue:read` (with `booked` + `nextBooking`) |
| GET | `/venues/availability` | `venue:read` |
| GET | `/venues/{id}`, `/venues/{id}/schedule` | `venue:read` |
| POST / PATCH / DELETE | `/venues`, `/venues/{id}` | `venue:manage` (global) |
| GET | `/events/{eventId}/allocations` | `venue:read_allocations` |
| POST | `/events/{eventId}/allocations` | `venue:request` (HoD scope) |
| GET | `/venue-allocations` | `venue:approve` \| `venue:read_allocations` |
| POST | `/venue-allocations/{id}/approve` \| `/reject` | `venue:approve` (global) |
| POST | `/venue-allocations/{id}/cancel` | `venue:cancel` \| `venue:approve` |

**Behaviour**

- Publishing an event that references a managed room is blocked (`422
  venue_not_approved`) until that room's allocation is approved.
- Approving an allocation sets `events.venue_id`; cancelling the last approved
  allocation clears it.
- Seed adds four university-wide rooms.
- 22 new integration tests (`tests/venues.integration.test.js`). Full suite: 593
  tests passing.

### Fixed — Head of Department could not read their own draft event

`assertCanSee` only accepted the event-level `event:read_assigned` key, so a
`DEPT_ADMIN` (who holds `event:read_dept`) received 404 when fetching an event's
detail or status history for a non-published event in their own department. The
guard now accepts the department read sibling. Regression coverage is in the
venues integration suite (the HoD reads the event it is allocating a room for).

### Added — dashboard analytics, feedback, certificates, waiting list, auth flows

Closes the decision-light gaps from `HANDOVER.md` §8.3 and unblocks the admin
dashboard for everything except push delivery and session-level attendance.

**Dashboard & roll-up reports (§5.13, §5.17)**

| Method | Path | Scope |
|---|---|---|
| GET | `/api/v1/dashboard` | Role-aware overview (institution / department / assigned events) |
| GET | `/api/v1/dashboard/departments/{departmentId}` | Department dashboard (404 out of scope) |
| GET | `/api/v1/dashboard/institution` | Super Admin (`report:read_any`) |
| GET | `/api/v1/reports/departments/{departmentId}/summary` | Department roll-up |
| GET | `/api/v1/reports/institution/summary` | Institution roll-up |

**Feedback (§5.15)** — configurable per event, one submission per confirmed
registration, per-question aggregate summary. Anonymous feedback remains off
pending product approval.

**Certificates (§5.14)** — event certificate config, issue / revoke / reissue
(one ACTIVE per registration), owner PDF download (dependency-free renderer),
public verification by opaque code with minimal disclosure.

**Waiting list (D-B resolved)** — `events.allowWaitlist`; a WAITLISTED entry
does not consume capacity; approve/waitlist/reject keep `registered_count`
correct.

**Auth flows** — admin-issued password reset (D-3 workaround, no email provider),
optional public self-registration creating PENDING students (D-1), set via
`ALLOW_SELF_REGISTRATION`.

**Data** — new migration `20261205093054_feedback_certificates_waitlist`
(`event_certificate_configs`, `certificates`, `event_feedback_forms`,
`feedback_questions`, `feedback_submissions`, `feedback_answers`,
`events.allow_waitlist`, partial unique index `certificates_active_unique`, and
a 1..5 rating CHECK).

**Tests** — `tests/new-features.integration.test.js` (18 tests) plus updated
registration waitlist expectations. Full suite: 42 files / 577 tests green.

### Added — event sessions & speakers (§5.10, §5.11)

The Prisma models for `event_sessions`, `speakers` and `event_speakers` existed
but had **no API**, so the feature was unreachable. It is now implemented:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/events/{eventId}/sessions` | List sessions (ordered) |
| POST | `/api/v1/events/{eventId}/sessions` | Create a session |
| PATCH | `/api/v1/events/{eventId}/sessions/{sessionId}` | Update a session |
| DELETE | `/api/v1/events/{eventId}/sessions/{sessionId}` | Delete a session |
| GET | `/api/v1/events/{eventId}/speakers` | List speakers |
| POST | `/api/v1/events/{eventId}/speakers` | Add a speaker (optionally linked to a session) |
| PATCH | `/api/v1/events/{eventId}/speakers/{speakerId}` | Update a speaker |
| DELETE | `/api/v1/events/{eventId}/speakers/{speakerId}` | Remove a speaker |

Rules enforced server-side:

- A session's `startAt`/`endAt` must fall inside the parent event window (422).
- `endAt` must be after `startAt` (400).
- A speaker may only link to a session belonging to the same event (422).
- Managing requires `event:update` at department or event-assignment scope;
  reading requires `event:read_dept`/`event:read_assigned`. Out-of-scope targets
  return 404, matching the project's 403/404 convention.
- Every mutation writes an audit row.

### Fixed — production could boot without required secrets

`src/config/env.js` treated `DATABASE_URL`, `JWT_ACCESS_SECRET` and the
Cloudinary credentials as optional in **every** environment. A production deploy
without them started successfully and then returned `500` on the first login or
upload instead of failing at deploy time.

- Production now refuses to start and names each missing variable.
- `JWT_ACCESS_SECRET` is resolved at call time rather than from the import-time
  `env` snapshot, so a secret provided after module load is honoured.

### Fixed — documentation

- Removed the dead `JWT_REFRESH_SECRET` variable. Refresh tokens are opaque
  values hashed at rest; they are not signed, so no refresh secret exists.
- Corrected the `payment_submissions` schema comment, which still said the
  duplicate-reference index was blocked on D-A. It has been created since the
  D-A decision was resolved.
- Added `.github/workflows/ci.yml` (lint, real-PostgreSQL tests, dependency
  audit) and this changelog.

---

## 2026-12-01 — Security and hardening pass

- **SEC-1/SEC-4**: reading participant payment data (submission detail, proof)
  now requires the `payment:read_assigned` verifier grant; `payment:configure`
  no longer satisfies it.
- **SEC-2**: CORS no longer enables credentials when the origin list is `*`.
- **SEC-3**: the attendance list returns participant names only to
  management-level grants; a scanner receives ids and check-in metadata.
- **D-A resolved**: duplicate payment references are enforced by a global
  partial unique index `payment_reference_unique (method, reference_normalized)
  WHERE status <> 'REJECTED'`.
- Upgraded `zod` 3.25 → 4.6.7 (GHSA-mrhx-c7xc-m3w5, request-path DoS).
- OpenAPI 3.0.3 spec with Swagger UI, drift-guarded by `tests/openapi.test.js`.
- Shared rate-limit store via `REDIS_URL`.

## 2026-12-01 — Integration review fixes

- Event cancellation now revokes issued tickets and notifies participants.
- Organizers can cancel/complete/archive their own assigned events.
- Payment report hides `verifiedAmount` from non-verifiers.
- Fixed capacity underflow on cancelling a non-capacity-holding registration.
- Refresh-token rotation re-checks under a row lock (reuse race closed).
- User listings no longer expose `phone`.

## 2026-12-01 — Initial implementation (Prompts 06–21)

- Backend foundation: Express 5, config/env validation, Pino, Helmet, CORS,
  rate limiting, health and readiness endpoints.
- Prisma schema (38 tables, 18 enums), initial migration with partial indexes
  and CHECK constraints, idempotent seed (7 roles, 6 categories).
- Authentication: login by email or student id, access tokens, opaque refresh
  tokens with rotation and reuse detection, logout, password change.
- Authorization: central permission catalog, role × department × event
  assignment resolution, deny-by-default `policy` middleware, object-level checks.
- Users, departments, event categories, events with full lifecycle.
- Registrations: custom forms, eligibility, transactional capacity, duplicate
  prevention, review, history.
- Manual payments: per-event config, submission with proof, verification,
  resubmission history, record-only refunds.
- QR tickets (opaque token, hash at rest) and atomic check-in with manual
  fallback and corrections.
- Committees and tasks, department-tour foundation, in-app notifications,
  event reports and CSV export, private media storage.
