# Integration Review — Findings and Fixes (Prompt 22)

Date: 2026-12-01
Scope: eight end-to-end flows (login/refresh → event lifecycle → registration →
manual payment → payment review → confirmation/ticket → QR check-in → manual
attendance). Findings were reproduced against a real PostgreSQL instance before
being fixed.

Legend: ✅ fixed with regression test · 📋 documented, no code change (policy).

---

## Critical

### C1. Event cancellation did not revoke issued tickets ✅
`revokeEventTickets()` existed but was never called; `transitionEvent()` treated
`cancel` as a bare status change. A cancelled event's QR still passed the ticket
check (only the event-status guard stopped it).

**Reproduced:** register → ticket `ACTIVE` → cancel → ticket **still `ACTIVE`**.

**Fix** (`events.service.js`): on `cancel`, inside the same transaction — revoke
all `ACTIVE`/`USED` tickets for the event, cancel active registrations, and
record `revokedTickets` in the audit row.

**Test:** `integration-fixes.test.js` — cancel revokes tickets; a revoked ticket
cannot be scanned; registration becomes `CANCELLED`.

### C2. Organizers could not cancel/complete/archive their own events ✅
`ASSIGNMENT_GRANTS.ORGANIZER` omitted `event:cancel`, `event:complete`,
`event:archive`, contradicting `ROLE-PERMISSIONS §5.2` E-09/E-10/E-11.

**Fix** (`permissions.constants.js`): the three keys are granted to the
`ORGANIZER` assignment, still scoped to the organizer's own event.
**Test:** organizer cancels own event (200); organizer cannot cancel another
department's event (403/404).

---

## High

### H1. Payment report exposed verified amounts to non-verifiers ✅
`verifiedAmount` was returned to anyone with report/registration read access,
including a Department Admin who is not an assigned verifier (D-F).

**Fix** (`reports.service.js`): the amount is computed only when the caller holds
`payment:read_assigned` or `payment:configure` for the event; otherwise it is
`null` (distinct from `"0"`).

### H2. Cancelling an event notified nobody ✅
**Fix:** after the cancel transaction commits, confirmed participants receive an
`EVENT_UPDATE` notification (fire-and-forget). **Test:** notification count
increases and mentions cancellation.

### H3. Cancellation was untested ✅
Covered by the new regression suite (C1/H2 block).

---

## Medium

### M1. Cancel decremented capacity unconditionally ✅ (found during fix work)
`cancelRegistration` always did `registeredCount - 1`. For a registration whose
status never incremented the counter this drove it to `-1` and the DB `CHECK`
constraint aborted the transaction with a **500**. This pre-dated the review and
was surfaced by the new tests.

**Fix:** decrement only when the previous status holds capacity
(`CAPACITY_HOLDING_STATUSES`) and clamp with `registeredCount: { gt: 0 }`.

### M2. Missing index for participant/report ordering ✅
**Fix** (`schema.prisma`): `@@index([eventId, registeredAt])` on `registrations`;
migration regenerated.

### M3. CSV export silently truncated at 10 000 rows ✅
**Fix** (`reports.controller.js`): emits `X-Export-Row-Limit`,
`X-Export-Total-Rows`, `X-Export-Truncated` headers and records `truncated` in the
audit row.

### M4. 403 vs 404 inconsistency between route guard and service ✅ (documented)
Route-level permission failures return **403** (no capability); service-level
object checks return **404** (exists but out of scope). This is now stated in
`API-CONTRACT.md`. No behaviour change — it is intentional and consistent
across modules.

### M5. Cancelling a paid registration left money unaddressed ✅ (no auto-refund)
**Fix** (`registrations.service.js`): if the cancelled registration had
`VERIFIED`/`SUBMITTED`/`UNDER_REVIEW` payment, assigned `PAYMENT_VERIFIER`s are
notified after commit and a `registration.cancel.payment_followup` audit row is
written. **No automatic refund is created** — refund policy is open decision
D-10. 📋

---

## Low

### L1. Refresh rotation race ✅
The reuse/expiry check ran outside the transaction, so two concurrent refreshes
of one token could both pass.

**Fix** (`auth.service.js`): `SELECT … FOR UPDATE` plus the re-check inside the
transaction. The family revocation is committed **before** the error is thrown
(throwing inside the transaction rolled the revocation back — caught by the
existing reuse-family test). **Test:** two concurrent refreshes → exactly one 200.

### L2. `event_speakers.sessionId` set-null path untested 📋
Low value; the FK behaviour is Prisma-default `SetNull`. Left as a known gap.

### L3. `phone` exposed on the user listing ✅
**Fix** (`users.service.js`): list projections omit `phone`; `GET/PATCH /users/me`
use `SELF_SELECT` so a user still sees their own number. **Test:** listing a
department's users contains no phone; `/users/me` does.

### L4. Duplicate `reports/summary` and `reports/registrations` routes ✅ (documented)
Intentional alias, now documented in `API-CONTRACT.md §13`.

### L5. Pino redaction patterns may over-redact 📋
`*.reference` can mask unrelated fields in logs. Cosmetic; left unchanged.

---

## Verification

- Full suite: **485 passed / 485**, 34 files.
- `npx eslint .` — 0 errors, 0 warnings.
- Migration regenerated and applied; seed idempotent.
- One regression introduced during fixing (the L1 rollback issue) was caught by
  the existing auth test and corrected.

## Remaining open decisions (unchanged by this review)

D-5 (event approver), D-10 (refund authority/policy), D-16/D-23 (field locks
after registration), D-A (payment-reference dedup scope), D-B (waiting list),
D-26 (manual check-in by committee/volunteer), D-F (dept admin as verifier).
