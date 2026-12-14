# KYAU Event Management Platform — Complete Workflow Reference

**Backend:** `kyau-event-backend` (Node.js · Express 5 · PostgreSQL · Prisma)
**Audience:** developers, university administrators, reviewers
**Scope:** every implemented workflow — venue allocation, event creation, registration, payment, ticketing, check-in, certificates, feedback.
**Verified against:** 593 passing tests (41 suites) on a live PostgreSQL instance.

---

## 1. System overview

Three clients share one backend REST API under `/api/v1`:

1. **Student / Participant mobile app** (React Native + Expo)
2. **Admin & Organizer web dashboard** (Next.js)
3. **Shared backend** — the single source of truth for authentication, authorization, event visibility, registration state, payment state, ticket validity, attendance, certificates, and audit records.

No business rule lives only in a client. The backend enforces every rule server-side.

### 1.1 Roles

| Role | Scope | What it represents |
|---|---|---|
| **SUPER_ADMIN** | Global | Full institution-wide administration; approves events and venues; manages rooms |
| **DEPT_ADMIN** | Department | The **Head of Department**; manages department events and requests rooms |
| **ORGANIZER** | Event (via assignment) | Faculty operating a specific assigned event |
| **STUDENT / GUEST** | Self | Participants |
| **COMMITTEE_MEMBER / VOLUNTEER** | Event (via assignment) | Least-privilege event staff |

Authorization never checks role *names* downstream. Every request resolves to a **principal** carrying permission keys scoped three ways: **global**, **per department**, and **per event**. Route guards ask "does this principal hold key X at scope Y?" — nothing more.

### 1.2 The 403 vs 404 rule

- **403** — the caller holds no such capability at all.
- **404** — the resource exists but is outside the caller's scope (existence is never disclosed).

Every list and detail endpoint is scoped so one department can never read another's data.

---

## 2. Venue & room allocation (new)

The headline feature: a Head of Department requests a room, a Super Admin approves it, and only then does the room show as **booked** in both apps.

### 2.1 The model

- **`venues`** — a manual catalogue of bookable rooms. A Super Admin adds them; each has a name, location, optional capacity, and an optional owning department (`null` = university-wide, e.g. the Main Auditorium).
- **`venue_allocations`** — the request/approval record linking a room to an event, with a booking window, a status, and the reviewer.

### 2.2 Lifecycle

```
Head of Department                        Super Admin
─────────────────                         ───────────
choose room in event creation
        │
        ▼
request room  ──────────────────────────► PENDING
                                             │
                          ┌──────────────────┼──────────────────┐
                          ▼                  ▼                  ▼
                      APPROVED           REJECTED          CANCELLED
                    (room = "booked")   (with note)     (by HoD or Super Admin)
```

- **PENDING** — a live request. It reserves the slot against competing requests for the same room, but is *not* shown to participants as booked.
- **APPROVED** — the room is officially allocated; it now renders as **booked** and is set as the event's venue.
- **REJECTED** — declined with a mandatory note; the room stays free.
- **CANCELLED** — withdrawn by the Head of Department or a Super Admin; frees the room and clears it from the event if it was the last approved allocation.

### 2.3 Who can do what

| Action | Who | Permission key |
|---|---|---|
| Add / edit / deactivate a venue | Super Admin | `venue:manage` (global) |
| See the catalogue & booking state | everyone (incl. students) | `venue:read` |
| Request a room for a department event | **Head of Department only** | `venue:request` (department scope) |
| Approve / reject a request | **Super Admin only** | `venue:approve` (global) |
| Cancel a request | HoD (own dept) or Super Admin | `venue:cancel` |

Because `venue:request` is held by `DEPT_ADMIN` at **department** scope, a Head of Department can request only for events owned by a department they administer. An assigned organizer — even one who can fully manage the event — cannot raise the request; that is the Head's authority.

### 2.4 Double-booking is impossible

Overlapping approved bookings of the same room are rejected at the database layer by a PostgreSQL **exclusion constraint** over a time range:

```sql
ALTER TABLE venue_allocations
  ADD CONSTRAINT venue_allocations_no_overlap
  EXCLUDE USING gist (
    venue_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (status = 'APPROVED');
```

Checking overlaps only in application code is not race-proof: two concurrent approvals can both read "no conflict" and both commit. The exclusion constraint makes the second commit fail regardless of timing. The service still pre-checks to return a clean `409 venue_unavailable`, but the database is the final authority.

An event **may** hold requests for several different rooms (parallel sessions); it may not hold two live requests for the *same* room — enforced by a partial unique index on `(event_id, venue_id)` where status is PENDING/APPROVED.

### 2.5 How "booked" reaches the apps

`GET /venues` and `GET /venues/:id` return each room with a derived state:

```json
{
  "name": "Main Auditorium",
  "capacity": 600,
  "booked": true,
  "nextBooking": {
    "eventId": "...",
    "eventTitle": "Annual Seminar",
    "startAt": "2026-12-10T09:00:00Z",
    "endAt": "2026-12-10T13:00:00Z",
    "ongoing": true
  }
}
```

`booked` is true only while an approved booking is in progress; `nextBooking` is the nearest upcoming or current approved booking. The mobile app and web dashboard render identical flags from one request.

Event detail additionally returns `venueId` and the resolved `venueRef` (`{ id, name, location, capacity }`).

### 2.6 Effect on event creation and publishing

- Event creation accepts a `venueId` from the catalogue (validated: must exist and be ACTIVE). This records the **intended** room — it is not yet a booking.
- An event is publishable with **either** a free-text `venue` (off-campus) **or** a managed approved room. If it references a managed room whose allocation is not yet APPROVED, publishing fails with `422 venue_not_approved`, so the apps never advertise an unconfirmed room.

### 2.7 Seed data

Four university-wide rooms ship in the seed (Main Auditorium, Central Seminar Hall, Conference Room, Multipurpose Hall). Administrators add more through `POST /venues`.

---

## 3. Event lifecycle

### 3.1 Statuses and transitions

```
DRAFT ──submit──► SUBMITTED ──approve──► APPROVED ──publish──► PUBLISHED ──complete──► COMPLETED ──archive──► ARCHIVED
  │                   │                                            │
  └──cancel──► CANCELLED ◄──cancel──────────────────────────────┘
                      │
                      └──archive──► ARCHIVED

SUBMITTED ──reject──► REJECTED ──submit──► SUBMITTED  (edit & resubmit)
```

Every transition is validated against a single transition table; an illegal move returns `409 invalid_transition`. Each change is written to `event_status_history` with the actor, timestamp, and reason.

### 3.2 Who drives each step

| Step | Who |
|---|---|
| Create draft | Organizer / Head of Department (within their department) |
| Submit | Head of Department / assigned organizer |
| Approve / reject | **Super Admin** (event approval is institution-level) |
| Publish | Head of Department / assigned organizer |
| Cancel | event owner or Super Admin (revokes tickets, cancels registrations, notifies participants) |
| Complete | after the event has ended |
| Archive | from COMPLETED or CANCELLED (terminal) |

### 3.3 Guardrails

- **Draft creation** requires `event:create` on the event's department.
- **Editing** is allowed while DRAFT / REJECTED / APPROVED / PUBLISHED. Once registrations exist, the fields that would invalidate them — `startAt`, `endAt`, `capacity`, `registrationCloseAt` — are locked (`422 event_locked_after_registrations`).
- An event cannot be moved to another department.
- **Publishing** requires title, description, and a location (free-text venue or approved room); the end time must be in the future.
- **Completing** requires the event to have ended.
- **Cancelling** revokes all active tickets, cancels active registrations, frees capacity, and notifies participants — all in one transaction.

---

## 4. Registration workflow

### 4.1 Statuses

`PENDING → APPROVED → CONFIRMED → CANCELLED / WITHDRAWN`, plus `REJECTED` and `WAITLISTED`.

### 4.2 The confirmation rule (one place)

A registration is **CONFIRMED** only when **both**:

1. It is **APPROVED** (or auto-approved because the event does not require approval), **and**
2. Payment is satisfied — **VERIFIED** (paid event) or **WAIVED** (free event).

Neither condition implies the other. Registration approval and payment verification are separate actions by separate roles.

### 4.3 Registering (free event)

1. The student opens a PUBLISHED event whose registration window is open.
2. The backend validates: event is PUBLISHED, now is within `[registrationOpenAt, registrationCloseAt]`, audience eligibility (a DEPARTMENT-only event requires the student's department to match).
3. Inside a transaction, the event row is locked (`SELECT ... FOR UPDATE`), capacity is re-checked, and `registeredCount` is incremented — so concurrent requests cannot overbook.
4. If the event is full and a waitlist is enabled, the registration is `WAITLISTED`; otherwise `409 capacity_exceeded`.
5. A duplicate active registration is impossible — a partial unique index on `(event_id, user_id)` rejects it (`409 duplicate_registration`).
6. If confirmation conditions are already met (no approval required, payment waived), the registration becomes `CONFIRMED` and a ticket is issued — all in the same transaction.

### 4.4 Registering (paid event)

The same steps produce a registration with `paymentStatus = UNPAID`. The student then follows the payment workflow (§5). The registration stays unconfirmed until the payment is verified.

### 4.5 Staff review

A Head of Department or assigned organizer with `registration:approve` approves or rejects. Approval cascades to CONFIRMED — and issues the ticket — only if payment is already satisfied. Capacity accounting for waitlist promotion happens under the same row lock.

### 4.6 Cancelling

A student may cancel before the event starts. Cancelling revokes the active ticket, releases the capacity slot if one was held, and flags the registration for payment-verifier attention (a paid registration may need a refund).

---

## 5. Manual payment workflow

There is **no payment gateway**. Money moves outside the platform; the platform records evidence and a human decision.

### 5.1 Configuration (per event, by organizer/HoD)

- Free or paid; fee amount in BDT; payment deadline.
- Enabled methods: bKash, Nagad, Rocket, Other MFS, Bank.
- Receiver account per method; proof-required flag; instructions.
- Marking an event free converts outstanding UNPAID registrations to WAIVED.

### 5.2 Submission (student)

The student sends money manually, then submits: method, amount (must equal the fee), sender account, transaction reference, paid-at time, and optionally a proof image. The reference is normalized and must be **globally unique**: the same real transaction reference can never appear on two submissions — enforced by a partial unique index excluding REJECTED rows.

### 5.3 Review (assigned verifier)

A payment verifier **assigned to that event** (`PAYMENT_VERIFIER` assignment — not merely a department admin) opens the submission and either:

- **Verify** → payment VERIFIED → if the registration is approved, it cascades to CONFIRMED and a ticket is issued.
- **Reject** (reason) → student may resubmit.
- **Request resubmission** (reason) → student uploads corrected evidence.

Every submission and decision is kept as history; a resubmission never erases earlier evidence. Proof files are private — never exposed as a public URL.

---

## 6. Ticketing & QR check-in

### 6.1 Ticket issuance

A ticket is issued **only** when a registration is CONFIRMED — automatically on confirmation, inside the same transaction. The raw token is an opaque 256-bit value returned only to its owner; the database stores only its SHA-256 hash. The QR payload is the token and contains **no** personal data.

### 6.2 Check-in window

Check-in is allowed from **2 hours before** the event start until the event ends, and only while the event is PUBLISHED or COMPLETED.

### 6.3 QR check-in (atomic)

Authorized staff (SCANNER / ORGANIZER assigned to **this** event) submit the scanned token. The backend performs a single atomic claim:

```sql
UPDATE tickets SET used_at = now(), used_by = $staff
WHERE token_hash = $h AND used_at IS NULL AND status = 'ACTIVE' AND event_id = $event
RETURNING id, registration_id;
```

Exactly one concurrent scan succeeds; a `UNIQUE` constraint on attendance records is the second backstop. The service verifies the registration is CONFIRMED before recording attendance.

### 6.4 Manual check-in & corrections

Manual check-in is available to SCANNER/ORGANIZER staff with a required reason. Attendance corrections (UNDO / REINSTATE / EDIT) are append-only — the correction row keeps a snapshot so the history survives even if the attendance record is deleted.

---

## 7. Certificates

### 7.1 Configuration (per event)

Enable certificates, set a title and optional body template, and a minimum attendance percentage.

### 7.2 Issuance

A certificate can be issued only for a CONFIRMED registration, and only when the event's certificate config is enabled. Eligibility is attendance-based. Each registration may hold at most one ACTIVE certificate.

### 7.3 Verification & reissue

Each certificate has a unique certificate number and an opaque public verification code. A public endpoint (`GET /certificates/verify/:code`) discloses only validity, recipient, event, and date. Certificates can be revoked (with reason) and reissued, preserving the chain. A PDF download is available to the recipient and to authorized staff.

---

## 8. Feedback

After a CONFIRMED registration, a participant may submit the event's feedback form (one submission per registration). Organizers read aggregate, per-question summaries — never participant identities.

---

## 9. Cross-cutting guarantees

### 9.1 Concurrency & integrity

- Capacity: row-locked counter, no overbooking.
- Duplicate registration: partial unique index.
- Duplicate payment reference: partial unique index (provider-aware normalization).
- Double booking: exclusion constraint (§2.4).
- Duplicate check-in: atomic UPDATE + unique attendance record.
- Ticket/certificate reissue: partial unique index for at-most-one-active.

### 9.2 Audit

Every sensitive action writes an audit row — actor, action, target, before/after summary, outcome, IP, timestamp. Passwords, tokens, and full document contents are stripped before persisting. Venue actions are audited: `venue.create`, `venue.update`, `venue.deactivate`, `venue.allocation.request`, `venue.allocation.approve`, `venue.allocation.reject`, `venue.allocation.cancel`.

### 9.3 Security

- JWT access tokens carry only `{ sub, tokenVersion }` — never roles or permissions, which are resolved server-side per request.
- Refresh tokens are opaque and hashed; rotation with reuse detection revokes the whole token family.
- `tokenVersion` invalidation on password change / deactivation.
- Helmet, CORS allow-list, global and per-route rate limits.
- Proof files and participant documents are private (Cloudinary), never public URLs.
- Server-side validation on every body, query, and path parameter.

### 9.4 API conventions

All responses use `{ success, message, data, meta }`; errors use `{ success: false, message, code, errors? }`. Lists are paginated. The OpenAPI document at `/api/v1/openapi.json` is asserted to match the mounted routes **in both directions** by a drift test, so it cannot silently fall out of date.

---

## 10. End-to-end scenario (venue + event + registration)

1. **Super Admin** adds a room `Lab 305` (`POST /venues`).
2. **Head of Department** creates a seminar event referencing `Lab 305` (`POST /events`, `venueId`).
3. **Head of Department** requests the room (`POST /events/:id/allocations`) → allocation `PENDING`. The room is *not* yet shown as booked.
4. **Super Admin** approves (`POST /venue-allocations/:id/approve`) → the room becomes **booked**, and `events.venueId` is set.
5. **Head of Department** submits, **Super Admin** approves the event, then publishes it. Publishing would have been blocked had the room still been unapproved.
6. **Students** discover the published event, register, and — for a free event — are confirmed with a QR ticket immediately.
7. **Staff** scan the QR at the door; attendance is recorded atomically.
8. After the event, certificates are issued to eligible participants and feedback opens.
9. If the Head of Department cancels the room allocation, the room reverts to **not booked** and the event's venue reference is cleared.

---

## 11. Documentation index

| Document | Purpose |
|---|---|
| `PROJECT_CONTEXT.md` | Top-level product source of truth |
| `docs/VENUES.md` | Venue & room allocation design |
| `docs/WORKFLOWS.md` | Event, registration, payment, ticket, check-in workflows |
| `docs/STATE-TRANSITIONS.md` | Legal state transitions and concurrency rules |
| `docs/ROLE-PERMISSIONS.md` | Role scopes and permission matrix |
| `docs/API-CONTRACT.md` | REST endpoints, validation, errors, pagination |
| `docs/ERD.md` | Data model, relationships, constraints |
| `docs/HANDOVER.md` | How to run, what is implemented |
