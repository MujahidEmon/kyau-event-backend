# State Transitions

**Document role:** Authoritative specification of legal state transitions for the MVP. **`PROJECT_CONTEXT.md` is the top-level source of truth.**
**Status:** **Proposal for approval.** No transition is implemented. Companion to [API-CONTRACT.md](API-CONTRACT.md), [ERD.md](ERD.md), [WORKFLOWS.md](WORKFLOWS.md).

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved.

Every transition below must be enforced **in the service layer** against an explicit transition table (`*.constants.js`), inside a transaction, with a status-history row and audit record. Illegal transitions return `409 invalid_transition` (API-CONTRACT §1.3/§2).

---

## 0. Rules That Apply to All State Machines

1. **Server-authoritative.** Client-supplied status is ignored; state changes only via the documented action.
2. **Explicit tables.** Each machine is a hard-coded `from → to` map; no implicit transitions.
3. **Transactional.** Multi-row effects (history, ticket, capacity, payment) happen in one DB transaction.
4. **History-preserving.** Persisted transitions append to `event_status_history` / `registration_status_history` / `payment_reviews`; nothing audit-relevant is overwritten.
5. **Deny by default.** A transition not in the table is rejected with `409`.
6. **Idempotent retries.** Re-issuing the same action on an already-transitioned resource returns the current state (`409` or the same result per endpoint note), never a double effect.

---

## 1. Event Lifecycle

### 1.1 Persisted statuses `[CONFIRMED — two-stage approval, 2026-12-14]`

`DRAFT`, `PENDING_HOD_APPROVAL`, `PENDING_SUPER_ADMIN_APPROVAL`, `APPROVED`,
`REJECTED`, `PUBLISHED`, `CANCELLED`, `COMPLETED`, `ARCHIVED`.

`SUBMITTED` is retained as a **legacy** status so rows created before the
two-stage workflow remain approvable; new submissions never use it.

### 1.2 Derived states (computed, not stored)

| Derived | Computed from |
|---|---|
| `REGISTRATION_OPEN` | `status = PUBLISHED` and `now ∈ [registrationOpenAt, registrationCloseAt]` |
| `REGISTRATION_CLOSED` | `status = PUBLISHED` and (`now < registrationOpenAt` or `now > registrationCloseAt`) |
| `ONGOING` | `status = PUBLISHED` and `now ∈ [startAt, endAt]` |

### 1.3 Transition table `[CONFIRMED — 2026-12-14]`

| # | From | Action | To | Actor (permission) | Guard | Effects | `[CONFIRMED]` |
|---|---|---|---|---|---|---|---|
| E-1 | DRAFT | submit | **creator-dependent** | E-03 | valid dates/fields | history + notify approvers | Two-stage |
| E-2 | PENDING_HOD_APPROVAL | hod_approve | PENDING_SUPER_ADMIN_APPROVAL | HOD (`event:hod_approve`) | actor ≠ creator | history, notify creator | D-21 |
| E-3 | PENDING_HOD_APPROVAL | hod_reject | REJECTED | HOD (`event:hod_reject`) | actor ≠ creator; reason | history, notify creator | D-21 |
| E-4 | REJECTED | submit | creator-dependent | E-03 | edits saved | history | — |
| E-5 | PENDING_SUPER_ADMIN_APPROVAL | approve | APPROVED | Super Admin (`event:approve`) | actor ≠ creator | `approved_by/at`, history, notify | D-21 |
| E-6 | PENDING_SUPER_ADMIN_APPROVAL | reject | REJECTED | Super Admin (`event:reject`) | actor ≠ creator; reason | history, notify | D-21 |
| E-7 | SUBMITTED (legacy) | approve / reject | APPROVED / REJECTED | Super Admin | actor ≠ creator | history, notify | Legacy |
| E-8 | APPROVED | publish | PUBLISHED | E-06 | required public fields; venue approved; date valid | `published_at`, history, notify | D-22 |
| E-9 | PUBLISHED | cancel | CANCELLED | E-09 | reason | invalidate tickets, notify, history | — |
| E-10 | PUBLISHED | complete | COMPLETED | E-10 | `now >= endAt` | history | — |
| E-11 | COMPLETED / CANCELLED | archive | ARCHIVED | E-11 | — | read-only, history | — |
| E-12 | DRAFT / PENDING_* / SUBMITTED | cancel | CANCELLED | E-09 | reason | history | — |

**`submit` target by creator authority:**

| Creator authority | Target |
|---|---|
| Super Admin | `APPROVED` (bypass) |
| HOD (department-scoped `DEPT_ADMIN`) | `PENDING_SUPER_ADMIN_APPROVAL` |
| Faculty / Organizer | `PENDING_HOD_APPROVAL` |

**Illegal examples (→ `409`):** `DRAFT → PUBLISHED`, `PENDING_HOD_APPROVAL → APPROVED` (stage skipped), `REJECTED → PUBLISHED`, `PUBLISHED → DRAFT`, `ARCHIVED → anything`.

### 1.3.1 Implementation (Prompt 12)

Implemented in `src/modules/events/events.constants.js` (`EVENT_TRANSITIONS`)
and enforced in `transitionEvent()`. Added guards beyond the table:

- `complete` requires `now >= endAt` → `422 event_not_ended`.
- `publish` requires title/description/venue and `endAt` in the future →
  `422 event_incomplete` / `422 event_window_invalid`.

**Cancel effects (integration review fix).** `event.cancel` now, in one
transaction: sets `CANCELLED`, **revokes every ACTIVE/USED ticket** for the event
(`revokeEventTickets`), cancels active registrations, and records the revoked
ticket count in the audit row. Participants are notified **after commit**
(fire-and-forget). Before this fix a cancelled event still accepted QR check-in.

**Two-stage approval (D-5 superseded 2026-12-14).** HOD (`DEPT_ADMIN`) holds
`event:hod_approve` / `event:hod_reject` at department scope; final
`event:approve` / `event:reject` remain Super-Admin-only. Self-approval is
rejected with `403 self_approval_forbidden` for every authority, including Super
Admin. Each approval row records `reviewerAuthority`, `stage` and `decision`.
Critical-field edits to an approved/published non-Super-Admin event re-open
approval (`decision: REAPPROVAL_REQUIRED`).

**Publish authority (D-22).** Organizers are not granted `event:publish`; only
Department Admin and Super Admin may publish after approval. Confirm D-22 if
organizers should publish their own events.

**Organizer lifecycle actions (integration review fix).** The `ORGANIZER`
assignment now grants `event:cancel`, `event:complete`, and `event:archive`,
matching `ROLE-PERMISSIONS §5.2` E-09/E-10/E-11. These remain scoped to the
organizer's own assigned event.

### 1.4 Registration-window changes

Not a status transition. `PATCH /events/{id}/registration-window` mutates timestamps while `PUBLISHED`; must keep `registrationOpenAt < registrationCloseAt <= startAt`. Disallowed once `COMPLETED`/`CANCELLED`/`ARCHIVED`.

### 1.5 Field-edit rules after publish `[OPEN D-23]`

Once registrations exist, changes to `startAt`, `endAt`, `capacity`, `registrationCloseAt` are restricted. **Proposed default:** these fields are locked after the first `CONFIRMED` registration; edits require cancellation or an explicit override with audit. Do not implement until D-23 is decided.

---

## 2. Registration Lifecycle

### 2.1 Statuses `[CONFIRMED §5.5]`

`PENDING`, `APPROVED`, `CONFIRMED`, `REJECTED`, `WAITLISTED`, `CANCELLED`, `WITHDRAWN`.

Payment status is a **separate** machine (§3). Registration and payment never imply each other.

### 2.2 Transition table `[PROPOSED]`

| # | From | Action | To | Actor (permission) | Guard | Effects | `[OPEN]` |
|---|---|---|---|---|---|---|---|
| R-1 | (none) | register | PENDING | R-01 | window open, capacity, eligible, no dup | reg row, history, count++ | D-6 |
| R-2 | (none) | register | APPROVED | R-01 | auto-approve policy, window, capacity | reg row, history, count++; may cascade (§2.3) | D-6 |
| R-3 | (none) | register | CONFIRMED | R-01 | free event + auto-approve | reg row, history, count++, ticket | D-6 |
| R-4 | (none) | register | WAITLISTED | R-01 | capacity full + waitlist enabled | reg row, history | D-B |
| R-5 | PENDING | approve | APPROVED | R-06 | `requiresApproval`; slot available | history; may cascade | D-6 |
| R-6 | PENDING | reject | REJECTED | R-07 | reason | history, count-- | — |
| R-7 | PENDING | waitlist | WAITLISTED | R-08 | waitlist enabled | history | D-B |
| R-8 | WAITLISTED | promote | APPROVED | R-08 | capacity available | history, count++; may cascade | D-B |
| R-9 | WAITLISTED | reject | REJECTED | R-07 | reason | history | — |
| R-10 | APPROVED | confirm | CONFIRMED | system (PV-05 / cascade) | payment `VERIFIED`\|\`WAIVED` | history, ticket | — |
| R-11 | PENDING/APPROVED/CONFIRMED | cancel(self) | CANCELLED | R-03 | cancellation window allowed | history, count--, revoke ticket | D-17 |
| R-12 | APPROVED/CONFIRMED | withdraw | WITHDRAWN | R-03 | withdrawal allowed | history, count--, revoke ticket | D-17 |

**`CONFIRMED` is the only state permitting ticket issuance** `[CONFIRMED]`.

### 2.3 Confirmation cascade `[CONFIRMED]`

Registration becomes `CONFIRMED` **only** when:
```
registration.status == APPROVED   (or auto-approved at creation)
AND payment.status ∈ { VERIFIED, WAIVED }
```
Evaluated in one place, inside the transaction that satisfies the second condition (payment verify → cascade to registration; registration approve → cascade if payment already satisfied). On cascade: set `CONFIRMED`, `confirmed_at`, append history, **issue ticket**, audit.

**Anti-rules (must be tested):**
- Payment `VERIFIED` alone must **not** confirm a `PENDING` registration.
- Registration `APPROVED` alone must **not** confirm an `UNPAID`/`SUBMITTED` registration.
- A `REJECTED` payment must not leave a `CONFIRMED` registration.

**Explicit confirm-with-verify (approved product change):** the verifier may
send `approvePending: true` on verify (or bulk verify). That is an explicit
approval decision, recorded as history `PENDING → APPROVED` by the verifier,
after which the normal cascade confirms, issues the ticket, and queues its
email. A plain verify without the flag still leaves `PENDING` untouched.

### 2.4 Illegal examples (→ `409`)

`CONFIRMED → APPROVED`, `REJECTED → CONFIRMED`, `CANCELLED → anything`, double `approve`, `cancel` after `WITHDRAWN`.

### 2.5 Implementation (Prompt 13)

Implemented in `src/modules/registrations/registrations.constants.js`
(`REGISTRATION_TRANSITIONS`, `isConfirmationSatisfied`) and enforced in the
service.

**Approval policy (D-6) — resolved at event level.** The approved mechanism is
the per-event flag `events.requiresApproval`:
- `true` → new registrations start `PENDING`; staff must approve.
- `false` → new registrations start `APPROVED` and, being `WAIVED` on a free
  event, immediately cascade to `CONFIRMED`.

No global auto/review rule was invented.

**Capacity concurrency.** `register()` issues `SELECT ... FOR UPDATE` on the
event row inside the transaction, re-reads `registeredCount`/`capacity`, and
increments the counter only when a slot exists. The partial unique index
`registrations_active_unique` is the second guard against duplicate active
registrations. Verified by a 6-concurrent-request test against capacity 2.

**Waiting list and self-cancellation** — not in this version. There is no route
for either; a full event returns `409 capacity_exceeded`. `WAITLISTED` and
`WITHDRAWN` remain valid only for older rows, and `CANCELLED` is set when staff
cancel the event. The matching rows in the tables above do not apply.

**Rejection** — allowed from `PENDING` and `APPROVED`, unless the payment is
`VERIFIED` (no refunds in this version): `409 payment_already_verified`.

**Confirmation cascade** — confirmed only via `isConfirmationSatisfied()`:
`status ∈ {APPROVED, CONFIRMED}` **and** `paymentStatus ∈ {VERIFIED, WAIVED}`.
A paid-but-unpaid approved registration stays `APPROVED` (asserted by test).

**Known gap — ticket issuance.** The cascade sets `CONFIRMED` but does **not**
yet issue a ticket; the attendance/ticket module is Prompt 16. Until then
`confirmedAt` is the authoritative signal that the confirmation rules were met.

---

## 3. Payment Lifecycle

### 3.1 Statuses `[CONFIRMED §5.6]`

`UNPAID`, `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `REFUNDED`. Plus `WAIVED` for free events (never enters the review machine).

### 3.2 Two levels

- **Submission status** — lifecycle of one `payment_submissions` row.
- **Registration payment status** — aggregate current state on the registration.

Both move together on review actions; the submission rows remain append-only history.

### 3.3 Transition table `[PROPOSED]`

| # | From (registration) | Action | To | Actor (permission) | Guard | Effects |
|---|---|---|---|---|---|---|
| P-1 | UNPAID | submit | SUBMITTED | P-02 | paid event, window open, method enabled, amount/ref valid, proof if required | new submission row, history |
| P-2 | REJECTED | submit | SUBMITTED | P-02 | same as P-1 | new submission row (old preserved) |
| P-3 | RESUBMISSION_REQUIRED | submit | SUBMITTED | P-02 | same as P-1 | new submission row (old preserved) |
| P-4 | SUBMITTED | open review | UNDER_REVIEW | system/manual | — | status only `[OPEN — auto?]` |
| P-5 | SUBMITTED/UNDER_REVIEW | verify | VERIFIED | PV-01 | assigned verifier | review row, status, **cascade §2.3** |
| P-6 | SUBMITTED/UNDER_REVIEW | reject | REJECTED | PV-02 | verifier, reason | review row; registration not confirmed |
| P-7 | SUBMITTED/UNDER_REVIEW | request-resubmission | RESUBMISSION_REQUIRED | PV-03 | verifier, reason | review row |
| P-8 | VERIFIED | refund | REFUNDED | P-05 | refund policy | refund row `[OPEN D-10]` |

### 3.4 Free events `[CONFIRMED]`

`isPaid = false` → registration `paymentStatus = WAIVED` at creation. Waived never transitions through review. Free bypasses **payment** verification only — not capacity, eligibility, or approval.

### 3.5 Illegal examples (→ `409`)

`VERIFIED → SUBMITTED` (direct), `REJECTED → VERIFIED` (must resubmit first), `UNPAID → VERIFIED`, verifying a submission twice, non-`VERIFIED` refund.

### 3.6 History preservation `[CONFIRMED]`

Every action appends a `payment_reviews` row (reviewer, decision, reason, timestamp). Resubmission creates a **new** submission; prior rows and decisions remain readable. Never `UPDATE` past submissions' evidence.

### 3.7 Implementation (Prompt 15)

Implemented in `src/modules/payments/payments.review.constants.js`
(`PAYMENT_TRANSITIONS`) and `payments.review.service.js`.

**Verifier authorization (requirement 1).** Enforced twice: the route requires
`payment:verify`/`payment:reject`/`payment:request_resubmission`/`payment:add_note`,
and the service independently requires an **`event_assignments` row of type
`PAYMENT_VERIFIER` for that event** (or an explicit per-assignment override).
A Department Admin is **not** a verifier by default (D-F) — verified by test.

**Transactions (requirement 9).** Each decision runs in one `$transaction`:
insert `payment_reviews` → update submission `status`/`reviewed_at` → update
registration `paymentStatus` → **recalculate confirmation** → audit.

**Confirmation recalculation (requirement 5).** `recalcConfirmation()` applies
`isConfirmationSatisfied()` from the registration module. Only `VERIFIED`
triggers it. It never un-confirms an existing `CONFIRMED` registration (that
would be a separate explicit action). If the registration is still `PENDING`,
payment becomes `VERIFIED` and the registration stays `PENDING` — the cascade
happens later at registration approval. Asserted by test.

**History (requirements 3 & 4).** `payment_reviews` is append-only; resubmission
creates a new `payment_submissions` row. Prior evidence (`reference_normalized`,
proof, decisions) is never overwritten. Asserted by test.

**Free events (requirement 6).** A paid review on an event whose config has
`isPaid = false` returns `422 free_event`. Free events use `WAIVED` and confirm
through the registration path.

**Refunds (requirement 7).** `POST /registrations/{id}/refunds` records a
`refunds` row and sets `paymentStatus = REFUNDED`. It responds with
`moneyMoved: false`; the platform never moves money. Only a `VERIFIED` payment
can be refunded (`409` otherwise).

**Refund authority (D-10).** `payment:record_refund` is held only by Super Admin,
so refunds are Super-Admin-only until D-10 is decided.

**Proof access (requirement 8).** Unchanged from Prompt 14: owner or assigned
staff only, metadata only, `url: null`; staff proof access is audited.

**Never automatic.** No response claims gateway/MFS verification. The only
truthful claim is that a human verifier approved a manually submitted reference.

---

## 4. Ticket Lifecycle

### 4.1 Statuses `[PROPOSED]`

`ACTIVE`, `REVOKED`, `USED`.

### 4.2 Transition table

| # | From | Action | To | Actor | Guard | Effects |
|---|---|---|---|---|---|---|
| T-1 | (none) | issue | ACTIVE | system | registration `CONFIRMED` | token generated, hash stored, raw returned to owner |
| T-2 | ACTIVE | check-in | USED | A-02 | event match, registration confirmed, window open, atomic claim | `used_at`, `used_by`, attendance row |
| T-3 | ACTIVE | revoke | REVOKED | E-14/E-13 | — | `revoked_at`; used on cancel/reissue |
| T-4 | ACTIVE | reissue | REVOKED (old) + ACTIVE (new) | E-14 | — | old revoked, new issued in one transaction |
| T-5 | USED | (corrected) | ACTIVE/REVOKED | A-04 | correction reason | via `attendance_corrections`, not direct update `[OPEN]` |

**Issue precondition:** only `CONFIRMED` registrations get tickets `[CONFIRMED]`.

### 4.3 Illegal examples (→ `409`)

`REVOKED → USED`, `USED → ACTIVE` without a correction, issuing for `PENDING`/`REJECTED`.

### 4.4 Implementation (Prompt 16)

Implemented in `src/modules/attendance/tickets.service.js`.

**Schema correction (approved deviation).** The ERD declared
`tickets.registration_id` as `@unique`. That contradicts T-4 (reissue keeps the
revoked row *and* creates a new active row). The column-unique was replaced by a
**partial unique index** `tickets_active_unique (registration_id) WHERE status = 'ACTIVE'`,
and `Registration.ticket` became `tickets Ticket[]`. See ERD §13.

**Token.** The QR code is a deterministic HMAC-signed token bound to the ticket
row (`t1.<ticketId>.<issuedAtMs>.<signature>`). The same fixed token is returned
by `GET /registrations/{id}/ticket`, rendered in the mobile app and web, and
embedded in the ticket email/preview. A random `token_hash` remains as a legacy
check-in backstop. No student PII is carried in the token.

**Payload.** The QR payload is the signed token itself — no student id, phone,
email, event title, fee, or payment data. Tested against PII patterns. Because
the signature covers ticket id + issuedAt, a participant cannot alter the code.

**Automatic issuance.** A ticket is issued inside the same transaction whenever a
registration transitions to `CONFIRMED` (registration auto-confirm, staff
approval with satisfied payment, or payment verification cascade).

**Owner retrieval.** `GET /registrations/{id}/ticket` refuses (409) unless the
registration is `CONFIRMED`. Re-fetching returns the **same fixed token**; the
token is never rotated by the participant and the app and email QR match.

**Staff reissue.** `POST /tickets/{ticketId}/reissue` revokes the current ticket
and creates a new one in one transaction, setting `reissued_from_id` to preserve
the chain. The new row yields a new fixed token; Requires `event:update` on the
event.

**Revocation.** Cancelling a registration revokes its active ticket in the same
transaction. `revokeEventTickets()` is provided for the event-cancel path
(Prompt 17 wiring).

**Never exposed.** Responses never include `token_hash`; only the owner receives
the fixed QR token, and staff reissue returns the new ticket's token to the
staff member.

---

## 5. Attendance Lifecycle

### 5.1 Model

Attendance is a record keyed uniquely by `registration_id` (one active attendance per registration). Corrections are append-only.

| # | Event | Action | Effect | Actor (permission) |
|---|---|---|---|---|
| A-1 | ticket claimed | create attendance | `attendance_records` row, method QR | A-02 |
| A-2 | no ticket | manual attendance | `attendance_records` row, method MANUAL, reason | A-03 `[OPEN D-26]` |
| A-3 | attendance exists | undo | `attendance_corrections(UNDO)`; ticket `used_at` reset per policy | A-04 |
| A-4 | attendance undone | reinstate | `attendance_corrections(REINSTATE)` | A-04 |
| A-5 | attendance exists | edit | `attendance_corrections(EDIT)` with reason | A-04 |

### 5.2 Concurrency `[CONFIRMED]`

Atomic one-shot claim; unique `attendance_records.registration_id`. Concurrent scans → exactly one succeeds; the rest `409 ticket_already_used`. Corrections never silently overwrite; every change is a new correction row + audit.

### 5.3 Implementation (Prompt 17)

Implemented in `src/modules/attendance/attendance.service.js`.

**Window (D-28 default).** Check-in allowed from `event.startAt − 2h` to
`event.endAt`, and only while the event is `PUBLISHED` or `COMPLETED`.
Outside that → `422 checkin_window_closed` / `422 event_not_checkinable`.

**Staff authorization (requirement 1).** Enforced twice: the route requires
`attendance:checkin` / `attendance:manual_checkin`, and the service independently
requires an `event_assignments` row **for that event** as `SCANNER` or
`ORGANIZER`. A scanner assigned to event A gets `403` on event B. Plain volunteer
or committee membership is not sufficient for manual check-in (D-26).

**Atomic claim (requirement 8).** QR check-in performs a single statement:

```sql
UPDATE tickets SET used_at = now(), used_by = $staff
 WHERE token_hash = $h AND used_at IS NULL AND status = 'ACTIVE'
   AND event_id = $event
 RETURNING id, registration_id
```

Zero rows means invalid / wrong-event / revoked / already-used. Verified with a
6-way concurrent scan race (exactly one 200, one attendance row).

**Wrong event.** A valid token from another event returns **404** (identical to
an unknown token) so event membership is never disclosed.

**Ordering.** The claim happens first; the registration is then verified to be
`CONFIRMED` and in this event. If not, the transaction throws and the claim is
rolled back — no partial state.

**Manual fallback (requirement 6).** Requires SCANNER/ORGANIZER, a reason
(5–300 chars), and is audited as `attendance.manual_checkin`. It marks the active
ticket used so ticket and attendance stay consistent.

**Response minimization (requirement 9).** Scanner responses contain only
`attendanceId, registrationId, participantName, eventId, method, checkedInAt,
status` — no email, phone, payment data, or token.

**Correction history (requirement 7).** Append-only `attendance_corrections`.
`UNDO` deletes the attendance record and resets the ticket's `used_at`/`used_by`
(D-31), then the participant may be checked in again.

**Schema correction (approved deviation).** `attendance_corrections.attendance_id`
was a required FK with `onDelete: Cascade`, so an `UNDO` would delete the
attendance row **and erase its own correction history**. Changed to a nullable FK
with `onDelete: SetNull`, and added `event_id`, `registration_id`, and a `snapshot`
so the correction record survives independently. See ERD §13.2.

---

## 6. User & Assignment States

### 6.1 User status `[PROPOSED]`

| From | Action | To | Effects |
|---|---|---|---|
| PENDING | activate | ACTIVE | welcome/notify `[OPEN D-3]` |
| ACTIVE | deactivate | INACTIVE | bump `token_version` (revoke tokens), audit |
| INACTIVE | activate | ACTIVE | audit |
| PENDING | (self-register) | PENDING→ACTIVE | only if D-1 approves self-registration |

### 6.2 Event assignment

`event_assignments` rows are created/removed via E-14. Adding/removing is itself an audited event; it does not change the user's global status.

---

## 7. Cross-Machine Coupling Matrix

Which action in one machine can trigger an effect in another:

| Trigger | Coupled effect | Transaction |
|---|---|---|
| Registration create (auto-confirm, free) | issue ticket | same tx |
| Registration approve + payment already satisfied | confirm + issue ticket | same tx |
| Payment verify + registration already approved | confirm + issue ticket | same tx |
| Registration cancel/withdraw | revoke ticket, capacity-- | same tx |
| Event cancel | revoke tickets, notify | same tx (+ async notify) |
| Check-in | mark ticket USED + attendance insert | same tx |
| Attendance undo | correction row + ticket state per policy | same tx |

**Rule:** every coupling above is atomic; never leave one side updated without the other.

---

## 8. Concurrency & Integrity Requirements `[CONFIRMED]`

| # | Concern | Mechanism |
|---|---|---|
| 1 | Overbooking | `SELECT ... FOR UPDATE` on event; atomic `UPDATE events SET registered_count = registered_count + 1 WHERE id=$1 AND registered_count < capacity RETURNING`; `CHECK (registered_count >= 0)` |
| 2 | Duplicate registration | partial unique `(event_id, user_id) WHERE status NOT IN (CANCELLED, WITHDRAWN, REJECTED)` |
| 3 | Duplicate payment reference | normalized ref + partial unique `(method, reference_normalized)` per D-A |
| 4 | Double check-in | atomic `UPDATE tickets ... WHERE used_at IS NULL ... RETURNING` + unique `attendance_records.registration_id` |
| 5 | Ticket reissue race | unique live ticket per registration; revoke+create in one tx |
| 6 | Confirmation vs verification race | single predicate evaluated in the payment-review transaction; row-level lock on registration |
| 7 | Capacity decrement race | decrement inside the same tx as cancel/reject; guard `registered_count >= 0` |
| 8 | Refresh reuse | `family_id` rotation + revoke-on-reuse |

**Retry semantics:** all mutating transitions are safe to retry; a unique-violation is mapped to the specific `409` code (`duplicate_registration`, `duplicate_payment_reference`, `ticket_already_used`), never a 500.

---

## 9. Idempotency Requirements

| Endpoint | Idempotency key | Duplicate-safe by |
|---|---|---|
| RG-01 register | `Idempotency-Key` | partial unique + state guard |
| RG-05/06 approve/reject | — | state guard (`409 invalid_transition`) |
| PY-06 payment submit | `Idempotency-Key` | unique reference + state guard |
| PY-11 verify | — | verifier assignment + state guard; review row unique per action `[OPEN]` |
| AT-01 check-in | — | atomic claim + unique attendance |
| TK-02 reissue | — | unique live ticket |

Replaying the exact same request with the same `Idempotency-Key` and payload returns the original response; the same key with a different payload returns `409`.

---

## 10. Open Transition Decisions

| Ref | Decision | Blocks |
|---|---|---|
| D-5 / D-21 | Approver role; self-approval allowed? | E-2, E-3 |
| D-6 | Auto vs reviewed registration; initial status | R-1..R-5 |
| D-B | Waiting list in MVP; capacity accounting | R-4, R-7, R-8 |
| D-17 (new) | Cancellation / withdrawal windows and rules | R-11, R-12 |
| D-23 | Published-field edit rules after registrations exist | §1.5 |
| P-4 auto-review | Does SUBMITTED auto-move to UNDER_REVIEW? | P-4 |
| D-10 | Refund policy/statuses | P-8 |
| D-26 | Committee/volunteer manual check-in | A-2 |
| Attendance undo | Does undo reset ticket `used_at`? | T-5, A-3 |
| D-12 | Per-session attendance | §5 |

---

## 11. Review Gate

1. Approve every transition table and resolve the `[OPEN]` decisions in §10.
2. Freeze the enums (they must match [ERD.md](ERD.md) §6).
3. Implement each machine as an explicit transition map + tests for **allowed** and **illegal** moves, plus concurrency tests for §8.

**No transition logic is implemented until this gate passes.**
