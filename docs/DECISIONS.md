# Decision Log

**Document role:** Central record of technical and product decisions. **`PROJECT_CONTEXT.md` is the top-level source of truth.**
**Status:** Implemented. Decisions still marked OPEN remain unresolved; see `docs/HANDOVER.md` §4.4 for how each affects behaviour today.

This log distinguishes three kinds of entry:

- **CONFIRMED** — fixed by `PROJECT_CONTEXT.md`. Change requires product-owner approval.
- **PROPOSED** — recommended by the team/agent. **Not yet approved.** Implementation on a proposed decision should be treated as provisional and reversible.
- **OPEN** — undecided. **Do not guess.** Implementation on the affected area blocks until resolved.

When an OPEN item is decided, move it into a CONFIRMED or PROPOSED entry with the date and rationale.

---

## 1. Confirmed Decisions

| ID | Decision | Source |
|---|---|---|
| C-1 | Modular monolith, one Express 5 app, one PostgreSQL DB. No microservices/K8s/Redis/queues without justification. | §6, §7 |
| C-2 | JavaScript ES Modules. No TypeScript. | §6 |
| C-3 | Stack: Node.js, Express 5, PostgreSQL, Prisma, Zod, JWT + refresh rotation, Argon2id/bcrypt, Pino, Helmet/CORS/rate-limit, Cloudinary, Swagger/OpenAPI. | §6 |
| C-4 | REST API under `/api/v1`. Consistent response/error envelope. | §8 |
| C-5 | Exactly six event categories: Seminar, Workshop, Conference, Training Session, Department Tour, Cultural Program. Others excluded. | §2 |
| C-6 | No payment gateway. Payments are manual MFS/bank transfers with proof + human verification. Never claim automatic MFS receipt. | §5.6, §10 |
| C-7 | Registration status and payment status are separate concepts/state machines. | §5.5, §9 |
| C-8 | Payment resubmissions preserve prior evidence and decisions (append-only history). | §5.6, §10.3 |
| C-9 | Authorization scoped by role × department × event assignment; deny by default; enforced server-side. | §4 |
| C-10 | QR token is opaque, unpredictable, contains no PII; store hash; one-time atomic check-in. | §5.9 |
| C-11 | Capacity, duplicate registration, duplicate attendance, and duplicate payment references protected by transactions + constraints, not frontend checks. | §5.5, §9 |
| C-12 | Sensitive actions audited; never log passwords/tokens/full documents. | §9, §19 |
| C-13 | Sensitive files (payment proof, documents) private; managed object storage; no predictable public URLs. | §5.16, §9 |
| C-14 | 10-day MVP priorities and post-MVP deferrals as listed in §11. | §11 |
| C-15 | Both clients use the same API; backend is source of truth for all business rules. | §3.3 |

## 2. Proposed Decisions

| ID | Proposal | Rationale | Affects |
|---|---|---|---|
| P-1 | Keep `sessions` and `speakers` as sub-resources of `events` for MVP, not standalone modules. | No independent lifecycle/scope; splitting now adds joins and route registries for no benefit. | ARCHITECTURE §3.1 |
| P-2 | `access-control` module exposes no routes; it is a service consumed by other modules. | Centralizes permission logic; satisfies "no hardcoded role checks in controllers." | ARCHITECTURE §3.2 |
| P-3 | Persist a smaller event status set + derive temporal states (REGISTRATION_OPEN/CLOSED, ONGOING). | §5.4 explicitly permits this. | WORKFLOWS §1 |
| P-4 | Services call other modules' services, never another module's Prisma models directly. | Keeps the monolith decomposable. | ARCHITECTURE §2 |
| P-5 | Duplicate-registration prevention via hand-written partial unique index SQL. | Prisma DSL cannot express partial indexes. | WORKFLOWS §2.5 |
| P-6 | Use `bcryptjs` (pure JS) instead of native bcrypt/argon2. | Windows workspace; native builds are painful. bcrypt is permitted by §6. | Stack choice — needs confirmation |
| P-7 | Use Vitest instead of Jest. | Native ESM support; Jest+ESM needs extra config. §6 permits either. | Stack choice — needs confirmation |
| P-8 | Payment-reference normalization: `trim → uppercase → strip spaces/hyphens`, provider-aware dedup. | §5.6 requires a safe normalization strategy. | WORKFLOWS §3.3 |
| P-9 | Event-wide attendance only for MVP (no per-session attendance). | Keeps MVP achievable; §12 permits deferral. | WORKFLOWS §5 |
| P-10 | Students-only MVP; external guests post-MVP. | Reduces eligibility complexity for first release. | ROLE-PERMISSIONS §4.3 |
| P-11 | Refunds are record-only in MVP; money moves outside the platform. | Matches manual payment model. | WORKFLOWS §3.4 |
| P-12 | All timestamps stored `timestamptz`; comparisons in UTC; event timezone retained for display. | Avoids window/timezone bugs. | ARCHITECTURE §9 |

## 3. Open Decisions (Must Be Resolved — Do Not Guess)

Carried from `PROJECT_CONTEXT.md` §16 plus items this planning surfaced. "Gates" = the prompt/day blocked.

### 3.1 From `PROJECT_CONTEXT.md` §16

| ID | Decision | Gates |
|---|---|---|
| D-1 | Account provisioning: student self-register vs admin-created/imported accounts? | Prompt 09 (auth) |
| D-2 | Authoritative student identity: student ID, institutional email, or both? | users/auth schema |
| D-3 | Email/SMS provider available? | password reset; notifications |
| ~~D-4~~ | **Resolved 2026-12-14** — ten academic departments seeded with stable codes; see §3.5. | — |
| ~~D-5~~ | **Resolved 2026-12-14** — two-stage HOD → Super Admin approval; see §3.5. | — |
| D-6 | Registrations auto-confirmed or organizer-reviewed? | registration initial status (Prompt 13) |
| D-7 | Which event types support group registration? | registrations scope |
| D-8 | Payment methods + receiver numbers configured per event? | payments config (Prompt 14) |
| D-9 | Which staff roles verify payments; how assigned? | payment verification (Prompt 15) |
| D-10 | Refund policy: who records, required fields/statuses? | refunds |
| D-11 | Public events open to external guests? | guest role/eligibility |
| D-12 | Attendance event-wide only or per-session? | attendance granularity |
| D-13 | Certificate eligibility (min attendance %)? | certificates (post-MVP) |
| D-14 | File retention for proofs/documents? | storage privacy policy |
| D-15 | Deployment hosting/domain/backup policy? | CI/deploy |

### 3.2 New decisions surfaced during planning

| ID | Decision | Why it matters | Gates |
|---|---|---|---|
| D-A | Payment-reference dedup scope: global per `(method, ref)`, per event, or per participant? | Determines the unique index and false-positive rate. | payments schema |
| **D-A (resolved)** | **GLOBAL per `(method, reference_normalized)`**, enforced by `payment_reference_unique` (excluding REJECTED). Rationale: a real MFS/bank reference identifies exactly one transaction, so it can never legitimately appear on two submissions. Cross-method collisions also conflict. | — | `prisma/sql/init_constraints.sql`, `payments.service.js` |
| D-B | Waiting list in MVP; does a waitlisted entry consume capacity? | Changes capacity accounting (`registered_count` semantics). | registration |
| D-C | Amount tolerance: exact match required, or under/over-payment → resubmission? | Payment validation rule. | payment submission |
| D-D | Is proof upload always required, or configurable per event? | §5.6 says "whether proof is required" → assume configurable; confirm. | payments config |
| D-E | Sessions/speakers module split vs sub-resources (see P-1). | Structural deviation from §7. | architecture |
| D-F | Can a Dept Admin verify payments for their department without explicit event assignment? | Tension between oversight and least-privilege verifier assignment. | authz |
| D-G | Event approval: same approver for all departments, or delegated per department? | Authz policy configuration. | events |
| D-H | Can Dept Admin provision users / assign roles within department? | Role-escalation risk. | users/authz |
| D-I | Infrastructure: Postgres connection string + Cloudinary credentials available? | Blocks Prompt 07 and Prompt 14 verification. | infra |

### 3.3 Authorization policy details (surfaced by the detailed matrix)

| ID | Decision | Proposed default | Gates |
|---|---|---|---|
| D-20 | May an Organizer create events from department membership alone, or only when assigned? | Yes within own department; cross-department requires assignment | authz / events |
| D-21 | Can an approver approve their own event? | No — independent approver | authz |
| D-22 | Can an Organizer publish, or only Dept Admin? | Only after approval; publisher ≤ approver rank | authz / events |
| D-23 | Which published-event fields are editable without re-approval? | Dates/capacity locked once registrations exist | authz / events |
| D-24 | May an Organizer assign payment verifiers/other staff? | Yes, within own event, only roles ≤ own | authz |
| D-25 | What participant data may a Committee Member see? | Registration + attendance basics only | authz / privacy |
| D-26 | May Committee/Volunteer perform manual check-in? | No, unless SCANNER assignment | authz / attendance |

### 3.4 API & transition details (surfaced by the API contract)

| ID | Decision | Proposed default | Gates |
|---|---|---|---|
| D-17 | Cancellation / withdrawal windows and rules for registrations | Allowed while PENDING/APPROVED/CONFIRMED before event start | registration |
| D-27 | Refresh-token transport (httpOnly cookie vs response body) | Body token + rotation | auth |
| D-28 | Check-in window (how early/late relative to event start) | Event start −2h to event end | attendance |
| D-29 | Internal event listing shape (`scope=mine`/`department`) | Single endpoint with permission-checked scope param | events |
| D-30 | Does `SUBMITTED` payment auto-move to `UNDER_REVIEW`? | Yes, on verifier open | payments |
| D-31 | Attendance undo resets ticket `used_at`? | Yes, with correction + audit | attendance |
| D-32 | File size caps and allowed MIME lists | Images ≤5MB, PDF ≤10MB | media |
| D-33 | Capacity `0`/`null` semantics (unlimited?) | Positive capacity only; no unlimited in MVP | events/registration |

### 3.5 Resolved during implementation

Decisions closed while building, with the rationale kept here so it is not lost.

| ID | Resolution | Rationale | Where |
|---|---|---|---|
| D-A | Duplicate payment reference is **global per `(method, reference_normalized)`**, enforced by `payment_reference_unique` (excluding `REJECTED`) | A real MFS/bank reference identifies exactly one transaction; it can never legitimately appear on two submissions, in any event or for any participant. Cross-method collisions also conflict. | `prisma/sql/init_constraints.sql`, `payments.service.js` |
| D-6 (event-level) | Approval policy is the per-event flag `events.requiresApproval`; no global auto/review rule | Already modelled; the flag expresses the policy without inventing a system-wide default. | `registrations.constants.js` |
| D-28 | Check-in window = `event.startAt − 2h` … `event.endAt` | Recorded proposed default; kept configurable in one constant. | `attendance.constants.js` |
| D-31 | `UNDO` resets the ticket's `used_at`/`used_by` | Lets a mis-scan be corrected without reissuing the ticket. | `attendance.service.js` |
| D-26 | Manual check-in requires a SCANNER or ORGANIZER assignment; volunteer/committee membership alone is insufficient | Least privilege for a destructive action. | `attendance.constants.js` |
| — | `POST /auth/login` now includes `department` in its user payload | It previously returned `department: null` while `GET /auth/me` returned the real one; clients caching the login response disagreed with a later call. | `auth.service.js`, `tests/identity-shape.test.js` |
| D-1 | Accounts remain **admin-created by default**. Public self-registration is opt-in via `ALLOW_SELF_REGISTRATION=true` and creates `PENDING` students that an administrator must activate (never immediate access). | Preserves university control over provisioning without blocking a public signup path. | `auth.service.js`, `users.routes.js`, `.env.example` |
| D-B | `WAITLISTED` does **not** consume a capacity slot. `events.allowWaitlist` lets registration at capacity create a waitlisted entry; staff may waitlist a pending entry (releasing its slot) and approve a waitlisted entry (claiming a slot). | Keeps `registered_count` equal to the number of slot-holding rows and avoids overbooking. | `registrations.service.js`, `events.validation.js` |
| D-3 (partial) | Password reset is **admin-issued**: `POST /users/{id}/password-reset` returns a single-use token (1 hour) for out-of-band delivery; `POST /auth/password/reset` completes it. Email-based forgot remains 501. | Unblocks reset without an email/SMS provider. | `auth.service.js`, `users.service.js` |
| D-13 | Certificate eligibility is **event-configurable** (`min_attendance_percentage`) rather than a global policy. With event-wide attendance, attended = 100% / not attended = 0%. | Avoids a global certificate policy while still enforcing eligibility. | `certificates.service.js` |
| **D-5 (superseded)** | **Two-stage event approval.** A FACULTY/ORGANIZER-created event submits to `PENDING_HOD_APPROVAL`; the department HOD reviews it (`hod-approve`/`hod-reject`), then it moves to `PENDING_SUPER_ADMIN_APPROVAL` for final Super-Admin approval. An HOD-created event goes straight to `PENDING_SUPER_ADMIN_APPROVAL`. A Super-Admin-created event is auto-approved on submit. `SUBMITTED` remains accepted for legacy rows. | Product-owner approved 2026-12-14. Replaces the deny-by-default single-stage behaviour recorded against D-5. | `events.constants.js`, `events.service.js` |
| **D-21 (applied)** | No actor may approve or reject their own event, **including a Super Admin**. Returns `403 self_approval_forbidden`. | Removes the creator-as-approver conflict of interest. | `events.service.js` |
| **D-24 (applied)** | `event:assign_staff` governs team management. A non-Super-Admin may only grant permission keys they themselves hold at the event/department scope (`403 permission_escalation`). | Prevents delegation from becoming privilege escalation. | `assignments.service.js` |
| **D-3 (email)** | Email uses **Resend** behind a durable `email_outbox` with retry/backoff, delivery status and a unique `dedupeKey`. With no `RESEND_API_KEY`, rows are `SKIPPED` and logged; email never blocks a workflow. Ticket QR token is cleared from the payload after delivery. | Enables real delivery without a hard dependency or duplicate sends. | `src/modules/email/*` |
| — | **Role vocabulary is additive.** Seed `FACULTY` (faculty/organizer) and `FACULTY_STAFF`; keep `ORGANIZER` as a legacy alias of `FACULTY`; `HOD` is the existing department-scoped `DEPT_ADMIN`. | Aligns with the prompt without a destructive rename or breaking existing grants/tests. | `permissions.constants.js`, `prisma/seed.js` |
| — | **Certificates render with `@react-pdf/renderer`** and a `qrcode` verification QR, a configurable KYAU logo and signature placeholders. PDFs are generated on demand; no public storage URL exists. | Meets the branded-certificate requirement while keeping private files private. | `certificate-pdf.js` |
| **D-4** | **Ten academic departments seeded** with stable codes: `ENG`, `CSE`, `BBA`, `PHR`, `BBT`, `MIC`, `EEE`, `LAW`, `MTE`, `ICT`. | Product owner supplied the official list on 2026-12-14. Idempotent `upsert` by code. | `prisma/seed.js` |

**Still open and blocking nothing:** D-2 (identity field),
D-7, D-8, D-9, D-10 (refunds), D-11, D-12 (session attendance), D-14, D-15, D-C,
D-D, D-E, D-F, D-17, D-27, D-29, D-30, D-32 (file caps are enforced in code but
not ratified). Push notifications and session-level attendance still require
product/external-provider input. D-3 is now partially resolved for transactional
email (Resend); email-based password reset remains unavailable.

## 4. Decision Format (for future entries)

When adding a decision, record:

```
ID:        D-x / P-x / C-x
Status:    Confirmed | Proposed | Open
Date:      YYYY-MM-DD
Decision:  one sentence
Context:   what problem/requirement
Rationale: why this option
Impact:    affected modules/docs
Approved-by: (product owner / reviewer) for Confirmed/Proposed
```

## 5. Blocking Decisions Summary (ordered by urgency)

Answer these first — they gate the critical path:

1. **D-1** Account provisioning.
2. **D-2** Authoritative student identity.
3. **D-6** Registration confirmation policy.
4. **D-9** Payment verifier assignment (and **D-F** dept-admin-as-verifier).
5. **D-I** Postgres + Cloudinary credentials.

Resolved: **D-4** (departments seeded), **D-5** (two-stage approval), **D-A**
(global payment-reference dedup).

Can proceed with proposed defaults if deferred: **D-7** (individual-only), **D-11** (students-only), **D-12** (event-wide), **D-10** (record-only), **P-6/P-7** (bcryptjs/Vitest).
