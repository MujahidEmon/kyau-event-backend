# Workflows & State Machines

**Document role:** Behavioral specification for the core flows. **`PROJECT_CONTEXT.md` is the top-level source of truth**; this document elaborates §5 and §10.
**Status:** Implemented. The workflows and state machines below match the running code; see `docs/STATE-TRANSITIONS.md` and `docs/HANDOVER.md`.

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved.

---

## 1. Event Lifecycle

### 1.1 Persisted statuses `[PROPOSED]`

`PROJECT_CONTEXT.md` §5.4 permits a smaller persisted set plus derived states. Proposal:

**Persisted enum:** `DRAFT`, `SUBMITTED`, `APPROVED`, `REJECTED`, `PUBLISHED`, `CANCELLED`, `COMPLETED`, `ARCHIVED`.

**Derived (computed, not stored):** `REGISTRATION_OPEN`, `REGISTRATION_CLOSED`, `ONGOING` — from timestamps + persisted status.

### 1.2 Transition table `[PROPOSED]`

| From | To | Actor | Notes |
|---|---|---|---|
| DRAFT | SUBMITTED | Organizer | Validates required fields before submit. |
| SUBMITTED | APPROVED | Approver `[OPEN #5]` | Writes reason/decision. |
| SUBMITTED | REJECTED | Approver `[OPEN #5]` | Reason required. |
| REJECTED | DRAFT | Organizer | Edit and resubmit loop. |
| APPROVED | PUBLISHED | Authorized publisher | Event becomes discoverable. |
| PUBLISHED | CANCELLED | Authorized organizer/admin | Notifies participants; invalidates tickets. |
| PUBLISHED | COMPLETED | Authorized organizer/admin | After event end; enables attendance finalization. |
| COMPLETED | ARCHIVED | Authorized admin | Read-only historical record. |
| DRAFT / SUBMITTED | CANCELLED | Authorized organizer/admin | Abandoned before publication. |

Every persisted transition writes an `event_status_history` row: `from`, `to`, `actorId`, `reason`, `at`.

### 1.3 Publication flow `[CONFIRMED flow]`

1. Authorized organizer creates `DRAFT`. Validation: `end > start`, `registrationClose ≤ eventStart`, `capacity ≥ 1`, category ∈ approved set, department = author's scope.
2. Submit → `SUBMITTED`. Notify approvers.
3. Approver approves/rejects with reason `[OPEN #5]`.
4. Publish → `PUBLISHED`; event discoverable.
5. Registration window is derived: open when `now ∈ [registrationOpenAt, registrationCloseAt]` **and** status `PUBLISHED`.
6. Cancel → `CANCELLED` + notify participants; tickets invalidated.

`[OPEN]` Whether approval is mandatory for every department, and which role approves (DECISIONS D-5).

## 2. Registration

### 2.1 Registration state machine `[CONFIRMED statuses; PROPOSED transitions]`

`PROJECT_CONTEXT.md` §5.5 lists: Pending, Submitted, Approved, Confirmed, Rejected, Waitlisted, Cancelled, Withdrawn. Proposed transitions:

```
PENDING ──approve──▶ APPROVED ──all conditions met──▶ CONFIRMED ──▶ CANCELLED / WITHDRAWN
   │
   ├──reject──▶ REJECTED
   └──waitlist──▶ WAITLISTED ──approve──▶ APPROVED
```

- `CONFIRMED` is the **only** state permitting ticket issuance, and only when the event's confirmation rule is satisfied.
- Exact initial status depends on the event's approval policy `[OPEN #6]`.

### 2.2 Payment status is separate `[CONFIRMED]`

Registration approval and payment verification are independent. A paid registration is `CONFIRMED` only when **all** required registration conditions are met **and** payment is `VERIFIED` (or `WAIVED` for free events). See §3.

### 2.3 Registration flow — all in one transaction `[CONFIRMED]`

1. Resolve user from the access token (never a client-supplied userId).
2. Lock the event row (`SELECT ... FOR UPDATE`); re-read status, window, capacity.
3. Eligibility: audience rules (department/university/external) `[OPEN #11]`.
4. Duplicate check: no active registration for `(event_id, user_id)`.
5. Capacity: `registeredCount < capacity`. If full → `WAITLISTED` if enabled, else `409`.
6. Validate custom form answers against `registration_form_fields` (required, type, options); store answers; store required documents privately.
7. Set initial registration status per event policy `[OPEN #6]`; set payment status `WAIVED` (free) or `UNPAID` (paid).
8. Write `registration_status_history`.
9. If free **and** auto-approved → `CONFIRMED` → issue ticket (§4).

### 2.4 Capacity race protection `[PROPOSED]`

Three layers:
1. `SELECT ... FOR UPDATE` on the event row serializes registration for that event (adequate at university scale).
2. Atomic conditional counter: `UPDATE events SET registered_count = registered_count + 1 WHERE id=$1 AND registered_count < capacity RETURNING ...`; zero rows → over capacity.
3. `CHECK (registered_count >= 0)` plus the partial unique index below.

### 2.5 Duplicate-registration prevention `[PROPOSED]` — Prisma limitation noted

Prisma's schema DSL **cannot express partial unique indexes**. A hand-written migration is required:

```sql
CREATE UNIQUE INDEX registrations_active_unique
  ON registrations (event_id, user_id)
  WHERE status NOT IN ('CANCELLED', 'WITHDRAWN', 'REJECTED');
```

This must be documented in the ERD and applied as raw SQL in a migration (Prompt 07).

## 3. Manual Payment

**Core constraint `[CONFIRMED]`:** no merchant account, no automatic gateway. Students pay outside the platform; the platform records details + proof; an authorized person verifies. **Never claim automatic MFS verification.**

### 3.1 Payment state machine `[CONFIRMED statuses; PROPOSED transitions]`

`PROJECT_CONTEXT.md` §5.6 statuses: Unpaid, Submitted, Under Review, Verified, Rejected, Resubmission Required, Refunded.

```
UNPAID ──submit──▶ SUBMITTED ──open review──▶ UNDER_REVIEW
                        │                         │
                        │              ┌──────────┼──────────────────┐
                        │              ▼          ▼                  ▼
                        │          VERIFIED    REJECTED     RESUBMISSION_REQUIRED
                        │              │                              │
                        │              ▼                              ▼ (new submission row;
                        │          REFUNDED                       SUBMITTED; history preserved)
                        └── free event: WAIVED (never enters this machine)
```

- `RESUBMISSION_REQUIRED → SUBMITTED` creates a **new** submission row; prior evidence/decisions remain.
- `REJECTED` keeps registration unconfirmed; a new submission may follow.

### 3.2 Payment configuration (per event) `[CONFIRMED]`

Free/paid; fee in BDT; payment deadline; enabled methods (bKash, Nagad, Rocket, other MFS, bank if enabled); receiver account/number + account type; instructions; proof required?; assigned verifier(s). Per-event configuration assumed `[OPEN #8]`.

### 3.3 Payment submission flow `[CONFIRMED]`

1. Ownership: registration belongs to authenticated user; event is paid; payment window open; not already `VERIFIED`.
2. Validate method is enabled for the event; receiver account present.
3. Validate amount against configured fee `[OPEN — exact match vs tolerance]`.
4. Upload proof → media stores privately (authenticated delivery, signed short-lived URLs); record media asset with purpose `payment_proof`.
5. Normalize reference (`trim → uppercase → strip spaces/hyphens`). Detect duplicates per a provider-aware policy `[OPEN — dedup scope]`.
6. Insert `payment_submissions` (append-only), payment status → `SUBMITTED`.
7. Never claim automatic verification in copy or code.

### 3.4 Payment verification flow `[CONFIRMED]`

1. Caller must be an **assigned verifier for that event** `[OPEN #9]` — not merely a department admin (unless policy says otherwise — DECISIONS D-F).
2. Actions: `verify` / `reject(reason)` / `request_resubmission(reason)` / `add_note`.
3. All in one transaction:
   - Insert `payment_reviews` row (verifier, decision, reason, at).
   - Move submission + payment status per transition table.
   - If `VERIFIED`: re-evaluate registration confirmation — if registration is `APPROVED` (or auto-approved) **and** payment now `VERIFIED` → registration `CONFIRMED` → issue ticket (§4).
   - If `REJECTED`/`RESUBMISSION_REQUIRED`: keep registration unconfirmed; allow a new submission (new row, old preserved).
4. Refund: record-only `refunds` row (amount, reason, recorded-by, at); money moves outside the platform `[OPEN #10]`.
5. Audit every decision. Proof access limited to owner + assigned verifiers/admins.

**Invariant to test hard:** payment `VERIFIED` alone must **not** confirm a registration still needing organizer approval; organizer `APPROVED` alone must **not** confirm a paid registration. Only the conjunction (per event rule) confirms.

### 3.5 Resubmission `[CONFIRMED]`

1. Verifier rejects or requests resubmission with a reason.
2. Student sees the decision + instructions.
3. Student submits corrected evidence → new submission row.
4. Previous submission and decision remain in history.
5. New submission reviewed separately.
6. Only authorized users view the evidence.

## 4. Ticket Issuance

`[CONFIRMED]` Triggered only when a registration transitions to `CONFIRMED`, inside the same transaction as the confirming action.

1. The QR token is a deterministic HMAC-signed token bound to the ticket row
   (`t1.<ticketId>.<issuedAtMs>.<hmac>`), identical in the app, web, and ticket
   email. A random `token_hash` is stored as a legacy check-in backstop.
2. The owner receives the fixed signed token; it never rotates on fetch and
   contains no PII. Staff reissue creates a new ticket row → new fixed token.
3. Ticket bound to `registration_id` + `event_id`, status `ACTIVE`.
4. QR payload = the signed token (no PII).
5. Revoke on: registration cancelled, event cancelled, organizer reissue. Reissue creates a new ticket and revokes the old.
6. Never expose `token_hash` or another user's token.

## 5. QR Check-In

`[CONFIRMED]` Endpoints (planned): `POST /api/v1/events/:eventId/attendance/check-in` (QR), `.../attendance/manual`.

1. Authorize: caller is `scanner`/`organizer` assigned to **this event** (§15: staff on A cannot check in B).
2. Verify the signed token (HMAC + ticket id/issuedAt) or legacy token hash; resolve ticket; verify: exists, `event_id` matches path, ticket `ACTIVE`, registration `CONFIRMED`, check-in window open.
3. Atomic one-shot claim — the concurrency guard:
   ```sql
   UPDATE tickets SET used_at = now(), used_by = $staff
   WHERE id = $ticketId AND issued_at = $issuedAt AND used_at IS NULL
     AND status = 'ACTIVE' AND event_id = $event
   RETURNING id, registration_id;
   ```
   Zero rows → already used / invalid / wrong event → `409`/`404`.
4. Insert `attendance_records` with `UNIQUE (registration_id)` as a second backstop.
5. Record method (`QR` | `MANUAL`), checker, timestamp. Manual check-in requires a reason and is audited.
6. Corrections (undo/recheck-in) append to `attendance_corrections`; never silently overwrite.
7. Scanner responses return minimal data (name, registration status, event) — no phone, no payment info.

## 6. Cross-Cutting Workflow Rules `[CONFIRMED]`

- Registration approval and payment verification are separate.
- Free events bypass payment verification but **not** capacity or approval rules.
- Preserve history: never overwrite audit-relevant status data; resubmissions append.
- Use transactions for multi-step critical workflows.
- Use DB constraints/uniqueness to protect capacity, attendance, and payment references.
- Core registration/payment/attendance correctness must never depend on notification delivery.

## 7. Open Workflow Decisions

| Ref | Decision |
|---|---|
| ~~D-5~~ | **Resolved 2026-12-14**: two-stage HOD → Super Admin approval (see §8). |
| D-6 | Auto-confirm vs organizer-reviewed registration (initial status). |
| D-7 | Which event types support group registration (MVP individual-only?). |
| D-8 | Payment methods + receiver numbers configured per event? |
| D-9 | Which roles verify payments; always explicitly event-assigned? |
| D-10 | Refund policy: who records, required fields/statuses. |
| D-11 | Public events open to external guests? |
| D-12 | Attendance event-wide only or per-session? |
| D-A | Payment-reference dedup scope (global / per event / per participant). |
| D-B | Waiting list in MVP; does a waitlisted entry consume capacity? |
| D-C | Amount tolerance (exact match vs resubmission for under/over-payment). |

Full list and impact in [DECISIONS.md](DECISIONS.md).

---

## 8. Two-stage event approval (implemented 2026-12-14)

1. A FACULTY or FACULTY_STAFF member creates a `DRAFT` event in their department.
2. `POST /events/{id}/submit` routes by **creator authority**:
   - Super Admin → `APPROVED` (bypass);
   - HOD (`DEPT_ADMIN` for the event's department) → `PENDING_SUPER_ADMIN_APPROVAL`;
   - Faculty / Organizer → `PENDING_HOD_APPROVAL`.
3. At `PENDING_HOD_APPROVAL`, the department HOD calls
   `POST /events/{id}/hod-approve` or `/hod-reject`.
   - Approval moves the event to `PENDING_SUPER_ADMIN_APPROVAL`.
   - Rejection requires a reason and sets `REJECTED` (editable + resubmittable).
4. At `PENDING_SUPER_ADMIN_APPROVAL`, a Super Admin calls
   `POST /events/{id}/approve` or `/reject`. Approval sets `approved_by/at`.
5. `POST /events/{id}/publish` requires `APPROVED` and a valid venue/window.
6. **No self-approval:** any approval action where `actor === createdBy` returns
   `403 self_approval_forbidden`, including for a Super Admin.
7. **Immutable history:** every transition appends to `event_status_history`
   with the actor, from/to status, remarks, `reviewerAuthority`, `stage`, and
   `decision`.
8. **Reapproval:** a critical edit (title, category, venue, dates, capacity,
   audience, visibility) to an `APPROVED`/`PUBLISHED` event created by a
   non-Super-Admin returns it to the creator-appropriate pending status with
   `decision: REAPPROVAL_REQUIRED`. Dates/capacity stay locked once registrations
   exist.
9. Notifications (approval requested, decision made) are emitted **after commit**
   and never block the transition. Ticket/certificate emails use the Resend
   outbox with retries; a delivery failure never rolls back a workflow.
