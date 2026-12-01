# Security Audit — Findings (Prompt 23)

Date: 2026-12-01
Scope: the thirteen areas listed in the audit brief. Findings marked **Reproduced**
were demonstrated against a live PostgreSQL instance, not inferred from reading
middleware.

Method: two adversarial probe suites —
`tests/security.audit.test.js` (27 probes) and
`tests/security.deep.audit.test.js` (10 probes) — plus `tests/security.cors.test.js`.

**No finding below is "secure because middleware exists".** Each claim is backed
by an executed request.

---

## Priority 1 — High

### SEC-1. Department admin can read payment proofs without being a verifier 🔴 Reproduced
**Where:** `src/modules/payments/payments.service.js` `assertCanRead()` (lines 30–41),
used by `getSubmission()` and `getProofForSubmission()`.

**Attack (safe reproduction):**
1. Student registers for a paid event and submits a payment with a proof image.
2. A `DEPT_ADMIN` of that department — who is **not** an assigned `PAYMENT_VERIFIER` —
   calls `GET /api/v1/payment-submissions/{id}/proof`.

**Observed:** `200` (probe `SK1`), and the same for submission detail (`SK2`).

**Why it is wrong:** `assertCanRead` accepts `payment:configure`, which `DEPT_ADMIN`
holds at department scope. That grants access to another participant's uploaded
payment evidence. It contradicts `ROLE-PERMISSIONS §4.4` and the intent recorded
in `permissions.constants.js:102` ("payment verification/read/proof omitted for
Dept Admin — D-F (event-assigned verifiers only)"). **The constant says deny; the
guard allows.** Proof of payment is financial PII.

**Fix (in scope):** remove `payment:configure` from the *read/proof* path and
require `payment:read_assigned` — held only by the `PAYMENT_VERIFIER` assignment
and Super Admin. `payment:configure` continues to allow configuring the event's
payment settings, which is a different capability.

---

## Priority 2 — Medium

### SEC-2. CORS reflects any origin while allowing credentials 🔴 Reproduced
**Where:** `src/app.js:20-23`.

**Attack:** with the default `CORS_ORIGINS=*`, `cors({ origin: true, credentials: true })`
echoes back whatever `Origin` the caller sends (`https://attacker.example`) and
sets `Access-Control-Allow-Credentials: true` (`CORS1`, `CORS2`).

**Impact today: limited.** Authentication uses Bearer tokens read by JS, not
cookies, so an attacker page cannot pull credentials from the browser jar. It
becomes dangerous the moment a cookie/session transport is introduced, and it
also silently permits any third-party site to call the API from a user's browser.

**Fix (in scope):** when `CORS_ORIGINS=*`, do **not** enable credentials
(`credentials: false`), and/or refuse to treat `*` as a reflect-all in
production. Explicit origin lists keep `credentials: true`.

### SEC-3. Scanner can list attendance including participant names
**Where:** `attendance.service.js` `listEventAttendance` — an event assignment
alone passes the read check.

**Observed:** `200` with participant full names (`SK3`).

**Assessment:** borderline by design — a `SCANNER` holding
`attendance:read_assigned` reading the check-in list is defensible. It is listed
so the product owner can decide whether a scanner should see names at all.
**Not changed** without a ruling.

### SEC-4. Dept admin reads payment submission *detail* (amounts, references)
Same root cause as SEC-1 but through `GET /payment-submissions/{id}` (`SK2`).
Fixed by the same change: the detail read must require the verifier grant, not
`payment:configure`.

---

## Priority 3 — Low / Informational

### SEC-5. `*.reference` in the pino redaction list can mask unrelated log fields
Cosmetic; over-redaction is the safe direction. No change.

### SEC-6. `optionalAuthenticate` swallows all errors silently
`authenticate.js` `optionalAuthenticate()` catches every error and continues
unauthenticated. Correct for optional endpoints, but a malformed-but-valid-signature
token is indistinguishable from absent. Informational.

### SEC-7. Login rate limit keyed by IP+identifier
Prevents one attacker locking out a shared-IP user, but allows a distributed
credential-stuffing attempt across many identifiers. Acceptable for MVP; note for
post-MVP (per-account throttling + lockout).

---

## Verified as correctly defended (each with a passing probe)

| Area | Probes | Result |
|---|---|---|
| Auth bypass — missing token on 7 surfaces | A1 | all `401` |
| `alg=none` forged JWT | A2 | `401` |
| Wrong-secret JWT | A3 | `401` |
| Deactivated user's live token | A4 | `401` |
| Stale `tokenVersion` after password change | A5 | `401` |
| IDOR — dept A admin reading dept B user/event | I1, I2 | `403/404` |
| IDOR — organizer of A on event B | I3 | `403/404` |
| IDOR — student reading another's registration/ticket | I4, I5 | `404` |
| IDOR — random UUID guessing | I6 | `404` |
| Role escalation — dept admin assign/provision | E1, E2 | `403` |
| Mass assignment — status/passwordHash/tokenVersion/roles | E3 | `400` each |
| Self-escalation to SUPER_ADMIN | E4 | `403/404` |
| Payment verify by non-verifier / dept admin / owner | P1, P2, SK6 | `403/404`; status unchanged |
| Proof endpoint unauthenticated | P3 | `401` |
| Upload — unsafe MIME, oversized, spoofed extension | U1, U2 | `400` each |
| Media read by another user | U3 | `403/404` |
| Response leaks — passwordHash/tokenVersion/tokenHash across 6 endpoints | L1, L2 | none present |
| Error responses contain no stack | L3 | none |
| QR payload opaque, no PII | Q1 | 43-char opaque token |
| Security headers (helmet), no `x-powered-by` | S1 | present |
| CSV export `nosniff` + attachment | S2 | present |
| Registration on non-published event | SK4 | `422` |
| Capacity under concurrent registration | SK5 | 1 of 2 created |
| Cross-event scanner | SK7 | `403/404` |
| Account enumeration via login | SK8 | identical status+message |
| Logout without token | SK9 | `401` |
| Report CSV unauthenticated | SK10 | `401` |
| Password/refresh handling | code review | bcrypt hashing, SHA-256 token hashes only, rotation + reuse detection, timing-equalised unknown-user path |

---

## Race conditions (targeted)

| Race | Mechanism | Verified |
|---|---|---|
| Overbooking | `SELECT … FOR UPDATE` + conditional counter | SK5, and the 6-way test in `registrations.integration.test.js` |
| Double check-in | atomic `UPDATE … WHERE used_at IS NULL RETURNING` + unique `attendance_records.registration_id` | `attendance.integration.test.js` 6-way test |
| Duplicate payment reference | normalised lookup (no unique index — D-A open) | `payments.integration.test.js` |
| Refresh reuse | row lock inside transaction | `integration-fixes.test.js` L1 |
| Confirmation vs verification | single predicate inside the review transaction | `payments.review.integration.test.js` |

**Known gap:** duplicate-payment-reference detection is *not* backed by a unique
index because decision D-A (global / per-event / per-participant) is unresolved.
Two simultaneous submissions of the same reference could both pass the check.
Documented in `DECISIONS.md`; needs D-A to close properly.

---

## Remediation applied

- **SEC-1 + SEC-4**: reading participant payment data (submission detail, proof)
  now requires `payment:read_assigned` (the verifier grant). `payment:configure`
  no longer satisfies it.
- **Regression caught during remediation:** the first attempt tightened the
  single `assertCanRead`, which also blocked a Department Admin from reading an
  event's *payment configuration* — a setting it is explicitly allowed to edit
  (`payments.integration.test.js` failed with 404). Split into
  `assertCanReadConfig` (configure/verify may read the config) and
  `assertCanRead` (only verifiers may read participant payment data). Both
  directions are now asserted.
- **SEC-2**: CORS no longer enables credentials when the origin list is `*`.
- **SEC-3 resolved**: the attendance list returns participant names only to
  callers with a management-level grant. A SCANNER still receives registration
  ids and check-in metadata, and `meta.namesIncluded` reports which view was
  returned.
- **D-A resolved**: duplicate transaction references are now enforced by a
  global unique index `payment_reference_unique (method, reference_normalized)
  WHERE status <> 'REJECTED'`. The pre-check remains for friendly errors; the
  unique violation is mapped to `409 duplicate_payment_reference`, closing the
  concurrent-submission race.
- Regression tests: `tests/security.audit.test.js` (27 probes),
  `tests/security.deep.audit.test.js` (10 probes), `tests/security.cors.test.js`.

## Verification

- Full suite: **524 passed / 524**, 37 files.
- `npx eslint .` — clean.
- Dependency audit: `zod` upgraded 3.25 → 4.6.7, resolving
  GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating oversized
  constrained collections — a DoS reachable through request validation).

**This audit does not declare the application secure.** It states which specific
attacks were executed and the result. Remaining known gaps: no dependency audit
of the Prisma toolchain advisories (dev-only), no penetration test, and no
production configuration review.
