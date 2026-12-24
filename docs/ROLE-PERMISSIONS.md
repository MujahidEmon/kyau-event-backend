# Roles & Permissions

**Document role:** Role scopes and the detailed permission matrix. **`PROJECT_CONTEXT.md` is the top-level source of truth**; this document elaborates §4 and §15.
**Status:** Documentation phase. **No authorization is implemented.** Everything in §5 is a **proposal for approval**, not a description of working code.
**Date:** 2026-11-30

**Labels:** `[CONFIRMED]` = from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved.

> **Deny by default.** Where any cell is unclear, access is denied and the ambiguity is recorded in §9 or [DECISIONS.md](DECISIONS.md). This matrix must be reviewed before Prompt 10 is implemented.

---

## 1. Roles `[CONFIRMED — 2026-12-14]`

| Role | Purpose |
|---|---|
| **Super Admin** (`SUPER_ADMIN`) | Full system-level administration; departments, users, global settings, roles, permissions; institution-wide events/reports; final event approval and venue approval. **On events created by someone else: read, approve and reject only** (2026-12-24, overrides the Super Admin entries for event actions in §5). |
| **Admin** (`ADMIN`, global) | Central administration only: creates **university-wide** central events, assigns their event staff, and manages those central events through an automatic event-scoped organizer assignment. Has **no department-event access** and **no account-level registration capability**; an explicit event-scoped assignment can still carry the corresponding grants for that one event. Final approval, venue catalogue/approval, and user/department administration stay with the Super Admin. |
| **Department Admin / HOD** (`DEPT_ADMIN`) | Manage users/events/reports within an assigned department. **Head of Department is a department-scoped `DEPT_ADMIN`**, not a separate role. Holds the first approval stage (`event:hod_approve` / `event:hod_reject`). |
| **Faculty** (`FACULTY`) | Create/manage all events in their department (including `department:read` and `event:assign_staff`); manage assigned event registrations, payment configuration, schedules, speakers, committees, attendance. Sensitive edits to approved/published events re-open HOD approval. Faculty also hold self-service participant keys and may register for an event when that event enables faculty registration. `ORGANIZER` is retained as a **legacy alias** with the same event-authoring grants. |
| **Faculty Staff** (`FACULTY_STAFF`) | Participate and take assigned event duties; **cannot create events by default**. Operational rights come only from `event_assignments`. |
| **Student** (`STUDENT`) | Browse eligible events; register; submit payment evidence; view ticket, attendance, certificates. |
| **Committee Member** (`COMMITTEE_MEMBER`) | Access only assigned event/committee functions. |
| **Volunteer** (`VOLUNTEER`) | Access only assigned volunteer tasks and permitted event operations; no broad admin. |
| **Guest / External Participant** (`GUEST`) | Optional; public event details + own registration data only. |

## 2. Scope Dimensions `[CONFIRMED]`

Authorization is a function of **role × scope**. Four scopes:

| Scope | Meaning | Example | Enforcement source |
|---|---|---|---|
| **Global** | Applies everywhere. | Super Admin | `user_roles` with `department_id = null` |
| **Department** | Limited to the user's `departmentId`. | Department Admin | `users.department_id` |
| **Event** | Limited to explicit `event_assignments`. | Organizer assigned to Event X | `event_assignments` row |
| **Self** | Limited to the caller's own records. | Student's own registration | row `user_id = caller.id` |

**Committee/volunteer** is an *event-level* grant with a restricted permission set (bounded event scope), not a separate scope.

**Non-negotiable rules `[CONFIRMED]`:**
- Authentication ≠ authorization. A valid login grants nothing by itself.
- A user assigned to one event does **not** automatically gain access to another.
- Committee members and volunteers get least privilege.
- Payment verification is limited to verifiers assigned to the relevant event.
- Enforce on the backend for every protected operation; never rely on hidden buttons or route guards.

## 3. Permission Catalog `[PROPOSED]`

Permissions are `resource:action` keys (`permissions.key` in [ERD.md](ERD.md) §2.1). Stable IDs below are referenced by the API contract (Prompt 05).

| Resource | Actions |
|---|---|
| `user` | `read_self`, `update_self`, `read_dept`, `read_any`, `create`, `update`, `deactivate`, `assign_role` |
| `department` | `read`, `create`, `update`, `deactivate`, `manage_admin` |
| `category` | `read`, `create`, `update`, `deactivate` |
| `event` | `create`, `update_draft`, `update`, `submit`, `hod_approve`, `hod_reject`, `approve`, `reject`, `publish`, `cancel`, `complete`, `archive`, `read_public`, `read_assigned`, `read_dept`, `read_any`, `assign_staff` |
| `food` | `read`, `manage` |
| `volunteer` | `manage` |
| `registration` | `create_self`, `read_self`, `read_assigned`, `read_dept`, `read_participant_data`, `approve`, `reject`, `export` |
| `payment` | `submit_self`, `read_self`, `read_assigned`, `configure`, `verify`, `request_resubmission`, `add_note`, `record_refund`, `read_proof` |
| `attendance` | `checkin`, `manual_checkin`, `correct`, `read_assigned` |
| `committee` | `read_assigned`, `manage`, `manage_tasks`, `update_own_task` |
| `report` | `read_assigned`, `read_dept`, `read_any`, `export` |
| `audit` | `read` |
| `certificate` | `issue`, `revoke`, `read_self` (post-MVP) |
| `feedback` | `submit_self`, `read_summary` (post-MVP) |

### 3.1 Catalog additions `[PROPOSED, implemented]`

Two keys were added during implementation because the matrix (§5) requires
distinct actions the catalog accidentally merged. Documented here rather than
silently introduced:

| New key | Why | Replaces |
|---|---|---|
| `event:update` | E-07 (update published), E-08 (registration window), E-15 (sessions/speakers) are distinct from editing a draft. | — |
| `payment:reject` | PV-02 (reject payment) is distinct from verify/resubmission. | — |

### 3.2 Venue / room-allocation keys `[PROPOSED, implemented]`

Added for the room-booking workflow (see [VENUES.md](VENUES.md)):

| Key | Granted to | Why |
|---|---|---|
| `venue:read` | every role (incl. Student/Guest), ORGANIZER assignment | both clients need the venue picker; reading a room's name/booking state is not sensitive |
| `venue:request` | **DEPT_ADMIN** (department scope) | the "only a Head of Department may request" rule |
| `venue:cancel` | DEPT_ADMIN (department scope) | withdraw a department's request |
| `venue:read_allocations` | DEPT_ADMIN, ORGANIZER assignment | see an event's / department's requests |
| `venue:manage` | SUPER_ADMIN (`*`, global) | add / edit / deactivate rooms manually |
| `venue:approve` | SUPER_ADMIN (global) only | accept or reject a room request |

Because `venue:request` is held by `DEPT_ADMIN` at **department** scope, a
department head can request only for events whose department they administer. An
assigned ORGANIZER does **not** receive `venue:request` — the room request is the
Head's authority, not the operational organizer's.

**Implementation note:** the centralized catalog lives in
`src/modules/access-control/permissions.constants.js`; role/assignment grants
and the scope resolver live beside it. Controllers must reference permission
keys only — never role names.

## 4. How to Read the Matrix (§5)

Each row is one action. Columns:

- **ID** — stable reference for the API contract.
- **Allowed roles** — union of roles that may perform it. Absent role = denied.
- **Scope** — `Global` / `Department` / `Event` / `Self` / combination.
- **Owner/assignment** — whether ownership or an event assignment is *required* in addition to role.
- **Audit** — `Yes` = must write `audit_logs`; `—` = no audit required; `Auto` = written automatically by the workflow.
- **Conditions** — additional server-side checks that must all hold.

Legend inside tables: **✅** allowed · **—** denied · **?** `[OPEN]`, denied until decided · **Req** required.

---

## 5. Detailed Permission Matrix `[PROPOSED — requires approval]`

### 5.1 User & Department Administration

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| U-01 | Read own profile | All authenticated | Self | Req (self) | — | Never return `password_hash`. |
| U-02 | Update own profile | All authenticated | Self | Req (self) | Yes | Allow-list fields only; no `status`, no roles, no `department_id`. |
| U-03 | Change own password | All authenticated | Self | Req (self) | Yes | Requires current password; bumps `token_version`. |
| U-04 | List users in own department | Super Admin, Dept Admin | Department | — | — | Dept Admin limited to `users.department_id = caller.department_id`. |
| U-05 | List all users | Super Admin | Global | — | — | Pagination + scoped public fields. |
| U-06 | Read arbitrary user detail | Super Admin; Dept Admin (dept only) | Global / Department | — | — | Dept Admin: target must be in caller's department. |
| U-07 | Provision (create) user | Super Admin; Dept Admin `[OPEN D-H]` | Global / Department | — | Yes | Admin-created accounts per provisioning policy `[OPEN D-1]`. Dept Admin may only create within own department, never a Super Admin. |
| U-08 | Update user details | Super Admin; Dept Admin (dept only) | Global / Department | — | Yes | No password/role/status via this action (separate actions). |
| U-09 | Activate / deactivate user | Super Admin; Dept Admin (dept only) | Global / Department | — | Yes | Dept Admin cannot deactivate a Super Admin or department admin `[OPEN D-H]`. Bumps `token_version`. |
| U-10 | Assign / revoke role | Super Admin; Dept Admin `?` `[OPEN D-H]` | Global / Department | — | Yes | **Deny by default for Dept Admin** until D-H decided. Cannot grant a role broader than own. No self-escalation. |
| U-11 | Create / update department | Super Admin | Global | — | Yes | — |
| U-12 | Deactivate department | Super Admin | Global | — | Yes | Blocked if active events/users remain `[OPEN]`. |
| U-13 | Set department admin | Super Admin | Global | — | Yes | Grants Dept Admin role scoped to that department. |
| U-14 | Read department list | Super Admin; Dept Admin (own only) | Global / Department | — | — | — |
| U-15 | Manage event categories | Super Admin | Global | — | Yes | Only the six approved categories; banned ones rejected. |

### 5.2 Event Lifecycle

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| E-01 | Create draft event | Super Admin; Dept Admin (own dept); Organizer (own dept) | Global / Department | — | Yes | Department from caller's scope, never client-supplied. Category ∈ six. Valid date windows. Organizer create-rights within department `[OPEN — see D-20]`. |
| E-02 | Edit own draft | Super Admin; Dept Admin (own dept); Organizer (creator **or** assigned) | Department / Event | Req | Yes | Only while `DRAFT`/`REJECTED`. Service re-checks `event.department_id` or assignment. |
| E-03 | Submit for approval | Super Admin; Dept Admin/HOD (own dept); Faculty/Organizer (creator/assigned) | Department / Event | Req | Yes | Target by creator authority: Super Admin → `PUBLISHED`; HOD → `PENDING_SUPER_ADMIN_APPROVAL`; Faculty → `PENDING_HOD_APPROVAL`. Writes status history. |
| E-04 | HOD first-stage approve | Dept Admin/HOD (own dept) | Department | — | Yes | `event:hod_approve`; actor ≠ creator; `PENDING_HOD_APPROVAL → PENDING_SUPER_ADMIN_APPROVAL`. Super Admin wildcard does not bypass the department HOD stage. |
| E-04b | Final approve | Super Admin | Global | — | Yes | `event:approve`; actor ≠ creator; `PENDING_SUPER_ADMIN_APPROVAL → PUBLISHED` (final approval publishes directly). |
| E-05 | HOD / final reject | Dept Admin/HOD (own dept) for the HOD stage; Super Admin for the final stage | Department / Global | — | Yes | `event:hod_reject` / `event:reject`; actor ≠ creator; reason required; sets `REJECTED`. |
| E-06 | Publish event | Super Admin; Dept Admin (own dept); legacy `APPROVED` rows only | Global / Department | — | Yes | Explicit publish is retained for legacy `APPROVED` events; current final approval publishes directly. |
| E-07 | Update published event | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Restrict fields that would invalidate existing registrations (dates/capacity) `[OPEN D-23]`. |
| E-08 | Close / reopen registration | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | — |
| E-09 | Cancel event | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Reason required; notifies participants; invalidates tickets. |
| E-10 | Complete event | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Only after `end_at`. |
| E-11 | Archive event | Super Admin; Dept Admin (own dept) | Global / Department | — | Yes | Only from `COMPLETED`/`CANCELLED`. |
| E-12 | Read public event detail | All (incl. Guest) | Global (public only) | — | — | Only `PUBLISHED` + `visibility = PUBLIC`. No private fields, no proof URLs. |
| E-13 | Read event detail (assigned/internal) | Super Admin; Dept Admin (own dept); Organizer (assigned); Committee/Volunteer (assigned) | Department / Event | Req for Organizer/Committee/Volunteer | — | Assignment required for Event-scope roles. |
| E-14 | Assign event staff / custom roles | Super Admin; Dept Admin/HOD (own dept); assigned organizer | Department / Event | Req if Organizer | Yes | Requires `event:assign_staff`. Per-event roles: EVENT_ORGANIZER, ATTENDANCE_SCANNER, REGISTRATION_MANAGER, FOOD_MANAGER, FINANCE_MANAGER, CERTIFICATE_MANAGER, VOLUNTEER_COORDINATOR, EVENT_STAFF, or a custom role. A non-Super-Admin may grant only permissions they hold (`permission_escalation`). |
| E-15 | Manage sessions & speakers | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Valid session time ranges; speakers linked to event. |
| E-16 | Manage announcements | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Recipients limited to event participants. |

### 5.3 Registration Review & Participant Data

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| R-01 | Register (self) | Student; Guest (public events only `[OPEN D-11]`) | Self | Req (self) | Auto | User from token, never body. Event `PUBLISHED`, window open, eligibility, capacity, no duplicate. |
| R-02 | Read own registrations | Student; Guest; any role for own records | Self | Req (self) | — | Only own rows. |
| R-03 | Cancel own registration | — | — | — | — | Not in this version. |
| R-04 | Read event registrations | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | — | Dept Admin cannot read another department's event. |
| R-05 | Read participant personal data | Super Admin; Dept Admin (own dept); Organizer (assigned); Committee (assigned, if granted) `?` | Department / Event | Req | — | Minimal fields; no payment proof; committee access `[OPEN D-25]`. |
| R-06 | Approve registration | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Only when event `requires_approval`; valid transition. |
| R-07 | Reject registration | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Reason required; frees capacity atomically. |
| R-08 | Waitlist | — | — | — | — | Not in this version. |
| R-09 | Export participant list | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Approved fields only; CSV formula-injection safe; same authz as R-04. |
| R-10 | Upload required documents (self) | Student; Guest | Self | Req (self) | Auto | Private media; type/size validated. |
| R-11 | Read participant documents | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req | Yes (access) | Private files; signed short-lived URLs. |

### 5.4 Payment Configuration & Submission

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| P-01 | Configure event payment (fee, methods, receiver, deadline, proof required) | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Free/paid; methods ∈ supported set; BDT `[OPEN D-8]`. |
| P-02 | Submit payment proof (self) | Student; Guest (if paid public event) | Self | Req (self) | Auto | Own registration; paid event; window open; amount per policy `[OPEN D-C]`; method enabled; private proof. |
| P-03 | Read own payment status | Student; Guest; any role for own records | Self | Req (self) | — | Own records only. |
| P-04 | Read event payment submissions | Super Admin; Dept Admin (own dept) `?`; Organizer (assigned) | Department / Event | Req if Organizer | — | Amounts/references visible; proof access limited by F-01. Dept Admin visibility `[OPEN D-F]`. |
| P-05 | Record refund | Super Admin; Dept Admin `[OPEN D-10]` | Global / Department | — | Yes | Record-only; money moved outside platform. |

### 5.5 Payment Verification

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| PV-01 | Verify payment | Super Admin; Organizer **assigned as PAYMENT_VERIFIER** | Global / Event | **Req (verifier assignment)** | Yes | Must hold `PAYMENT_VERIFIER` assignment for *this* event. Department Admin **not** inherently a verifier `[OPEN D-F]`. Valid `SUBMITTED`/`UNDER_REVIEW` state. |
| PV-02 | Reject payment | Same as PV-01 | Global / Event | Req (verifier assignment) | Yes | Reason required; does not confirm registration. |
| PV-03 | Request resubmission | Same as PV-01 | Global / Event | Req (verifier assignment) | Yes | Reason required; new submission appended; old preserved. |
| PV-04 | Add internal review note | Same as PV-01 | Global / Event | Req (verifier assignment) | Yes | Note never shown to participant. |
| PV-05 | Re-evaluate registration confirmation | System (triggered by PV-01/02/03) | — | Auto | Auto | Confirmation predicate: registration `APPROVED`(or auto) **and** payment `VERIFIED`/`WAIVED` → `CONFIRMED` + ticket, in one transaction. |

**Critical invariant `[CONFIRMED]`:** PV-01 alone must not confirm a registration awaiting approval; R-06 alone must not confirm a paid registration awaiting payment. Only the conjunction confirms.

### 5.6 Proof-File Access

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| F-01 | Access payment proof file | Super Admin; Organizer **assigned as PAYMENT_VERIFIER**; owning Student/Guest | Global / Event / Self | Req (verifier assignment **or** owner) | Yes (staff access) | Signed short-lived URL; never public; never in public event payloads. Non-verifier staff denied. |
| F-02 | Access registration document | Super Admin; Dept Admin (own dept); Organizer (assigned); owning Student/Guest | Department / Event / Self | Req | Yes (staff access) | Private; purpose-bound. |
| F-03 | Upload media | Super Admin; Dept Admin; Organizer (assigned); Student/Guest (own docs/proof) | Scoped | Req | Auto | Server-controlled path; MIME/extension/size/purpose validated. |

### 5.7 Committees & Tasks

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| C-01 | Create / update committee | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Committee type ∈ approved list. |
| C-02 | Assign / remove committee member or lead | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Membership grants only committee-scoped rights, never event admin. |
| C-03 | Read committee data | Super Admin; Dept Admin (own dept); Organizer (assigned); Committee member (assigned) | Department / Event | Req | — | Committee member sees only own committee(s). |
| C-04 | Create / assign task | Super Admin; Dept Admin (own dept); Organizer (assigned); Committee lead (assigned) | Department / Event | Req | Yes | Lead may assign within own committee only. |
| C-05 | Update own assigned task | Committee member; Volunteer (assigned) | Event | Req (assignee) | — | Status/notes only; cannot reassign. |
| C-06 | Update any task in committee | Super Admin; Dept Admin (own dept); Organizer (assigned); Committee lead (own committee) | Department / Event | Req | Yes | — |

### 5.8 QR & Manual Attendance

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| A-01 | View own ticket / QR | Student; Guest; any role for own ticket | Self | Req (self) | — | Raw token returned to owner only; never another user's. |
| A-02 | QR check-in | Super Admin; Organizer (assigned); **SCANNER** (assigned); Committee/Volunteer `?` | Global / Event | **Req (event assignment)** | Yes | Staff assigned to *this* event only. Atomic ticket claim; registration `CONFIRMED`; window open. |
| A-03 | Manual check-in | Super Admin; Organizer (assigned); SCANNER (assigned) | Global / Event | Req (event assignment) | Yes | Reason required; same duplicate prevention. Committee/volunteer manual `?` `[OPEN D-26]`. |
| A-04 | Correct attendance (undo/reinstate) | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | Yes | Append to correction history; never overwrite. |
| A-05 | Read attendance list | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | — | Minimal fields; no payment data. |

### 5.9 Reports & Exports

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| RP-01 | Event-scoped report | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | — | Same authz as underlying data. |
| RP-02 | Department report | Super Admin; Dept Admin (own dept) | Global / Department | — | — | Only own department. |
| RP-03 | Institution report | Super Admin | Global | — | — | — |
| RP-04 | Export (CSV/Excel) | Super Admin; Dept Admin (own dept); Organizer (assigned); Student (own data) | Scoped | Req | Yes | Approved fields; formula-injection safe; enforce same permissions as read endpoints. |

### 5.10 Certificates (post-MVP)

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| CT-01 | Issue certificate | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req | Yes | Eligibility rules `[OPEN D-13]`. |
| CT-02 | Revoke / reissue certificate | Super Admin; Dept Admin (own dept) | Global / Department | — | Yes | Unique certificate ID; verification token. |
| CT-03 | View own certificate | Student; Guest | Self | Req (self) | — | Minimal public verification page. |

### 5.11 Feedback (post-MVP)

| ID | Action | Allowed roles | Scope | Owner/assignment | Audit | Conditions |
|---|---|---|---|---|---|---|
| FB-01 | Submit feedback | Student; Guest; eligible participants | Self | Req (eligible registration) | Auto | Only eligible participants; anonymity per policy `[OPEN]`. |
| FB-02 | Read feedback summary | Super Admin; Dept Admin (own dept); Organizer (assigned) | Department / Event | Req if Organizer | — | No individual identity if anonymous. |

---

## 6. Summary Role × Scope Matrix

Coarse view of maximum reach per domain. **Detailed rules in §5 always win.**

| Domain | Super Admin | Dept Admin | Organizer | Student | Committee | Volunteer | Guest |
|---|---|---|---|---|---|---|---|
| Users & departments | Global | Dept (limited) | — | Self | Self | Self | Self |
| Event lifecycle | Global | Dept | Event (assigned) | Read public | Read assigned | Read assigned | Read public |
| Registration review | Global | Dept | Event (assigned) | Self | — | — | Self |
| Participant data | Global | Dept | Event (assigned) | Self | Assigned `?` | — | Self |
| Payment config | Global | Dept | Event (assigned) | — | — | — | — |
| Payment verification | Global | — `[D-F]` | **Verifier-assigned only** | — | — | — | — |
| Proof-file access | Global | Dept docs `?` | Verifier-assigned | Own only | — | — | Own only |
| Committees/tasks | Global | Dept | Event (assigned) | — | Assigned | Assigned (own tasks) | — |
| QR / manual attendance | Global | Dept | Event (assigned) | Own ticket | `?` | `?` | Own ticket |
| Reports/exports | Global | Dept | Event (assigned) | Own data | — | — | Own data |
| Certificates | Global | Dept | Event (assigned) | Self | — | — | Self |
| Feedback | Global | Dept | Event (assigned) | Self | Self | Self | Self |

---

## 7. Audit Requirements `[CONFIRMED]`

Every `Audit = Yes` row writes `audit_logs` (actor, action, target, timestamp, safe change summary, outcome). Mandatory categories:

- User create/update/deactivate; role assignment; department changes (U-07–U-13).
- Event create/submit/approve/reject/publish/cancel/complete/archive; staff assignment (E-01–E-16).
- Registration approve/reject; capacity-affecting changes (R-06–R-09).
- Payment config changes; **every** payment verification decision; refund records (P-01, P-05, PV-01–PV-04).
- Proof/document staff access (F-01, F-02).
- Attendance check-in (esp. manual) and corrections (A-02–A-04).
- Exports (RP-04).
- Certificate issue/revoke (post-MVP).

Never log passwords, access tokens, refresh tokens, or full sensitive documents.

---

## 8. Scope Enforcement Notes `[PROPOSED]`

- **Object-level checks are mandatory (IDOR defense).** After a route-level permission passes, the service re-verifies the resource belongs to the caller's scope: `event.department_id === caller.department_id` **or** a matching `event_assignments` row exists.
- **Event assignment is bounded:** an assignment to Event A grants nothing for Event B.
- **Department scope is live:** read `user.department_id` from the DB on each check, not from the token; changing a department changes access immediately (and is audited).
- **Verifier scope is assignment-based:** `PAYMENT_VERIFIER` on the specific event, never inferred from department membership (until D-F is decided otherwise).
- **Deny by default:** unresolvable permission or missing scope → `403`.
- **No self-service escalation:** no role grants a broader role than the actor holds; no actor can grant themselves rights.

---

## 9. Open Policy Decisions

Cross-referenced to [DECISIONS.md](DECISIONS.md). **Deny by default until resolved.**

| Ref | Decision | Current default |
|---|---|---|
| D-1 | Account provisioning: self-register vs admin-created | Admin-created assumed; `users.status` per policy |
| D-5 / D-G | Which role approves events; delegated per department? | Dept Admin within own dept `[OPEN]` |
| D-6 | Auto-confirm vs organizer-reviewed registration | `events.requires_approval`; flow `[OPEN]` |
| D-9 | Which roles verify payments; always explicitly assigned? | Assigned `PAYMENT_VERIFIER` only |
| D-F | Does Dept Admin inherently verify payments for their dept? | **No** — assignment required |
| D-10 | Who records refunds; required fields/statuses | Super Admin only `[OPEN]` |
| D-11 | External guests allowed in MVP? | Students-only `[PROPOSED]` |
| D-12 | Attendance event-wide vs per-session | Event-wide `[PROPOSED]` |
| D-H | Can Dept Admin provision users / assign roles in dept? | Role assignment **No**; provisioning `[OPEN]` |
| D-20 | Can an Organizer create events outside an explicit assignment (mere department membership)? | `[OPEN]` — propose: yes within own dept, else assignment |
| D-21 | Can an approver approve their own event? | `[OPEN]` — propose: no |
| D-22 | Can an Organizer publish, or only Dept Admin? | `[OPEN]` — propose: only after approval |
| D-23 | Which published-event fields are editable without re-approval? | `[OPEN]` — propose: dates/capacity locked after registrations |
| D-24 | May an Organizer assign payment verifiers/other staff? | `[OPEN]` — propose: only within own event, roles ≤ own |
| D-25 | What participant data may a Committee Member see? | `[OPEN]` — propose: only registration + attendance basics |
| D-26 | May Committee/Volunteer perform manual check-in? | `[OPEN]` — propose: no unless SCANNER assignment |
| D-13 | Certificate eligibility (min attendance %) | Post-MVP |

---

## 10. Review Gate

This matrix is a **proposal**. Before Prompt 10 (authorization implementation):

1. Product owner approves roles, scopes, and every `?`/`[OPEN]` row or confirms the proposed default.
2. Resolved decisions are moved into [DECISIONS.md](DECISIONS.md) as Confirmed/Proposed.
3. The permission catalog (§3) is frozen and referenced by the API contract (Prompt 05).

**No authorization code is written until this gate passes.**
