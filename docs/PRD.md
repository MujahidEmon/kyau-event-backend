# Product Requirements Document (PRD)

**Project:** KYAU University Event & Seminar Management System
**Document role:** Approved-scope summary. **`PROJECT_CONTEXT.md` is the top-level source of truth**; this PRD restates and organises it. On conflict, `PROJECT_CONTEXT.md` wins.
**Status:** Implemented (MVP scope). See `docs/HANDOVER.md` for the implemented / partial / deferred split.

**Labels:** `[CONFIRMED]` = requirement from `PROJECT_CONTEXT.md` · `[PROPOSED]` = needs approval · `[OPEN]` = unresolved decision, do not guess.

---

## 1. Product Vision `[CONFIRMED]`

A reliable, secure, mobile-first university event platform that lets:
- **Students** discover events, register, submit manual payment evidence, receive QR tickets, and participate.
- **Faculty / Organizers** create and manage events, review registrations and payments, manage committees, and record attendance.
- **Department Admins / Super Admins** oversee institution-level operations, reporting, and access control.

The system consists of a **student mobile app**, an **admin/organizer web dashboard**, a **shared REST API**, and a **PostgreSQL database**. Both clients consume the same versioned API.

## 2. Product Principles `[CONFIRMED]`

- Secure by default; never trust client-side validation or role claims.
- Simple workflows for students, faculty, and organizers.
- Modular, maintainable code without unnecessary architectural complexity.
- Clear separation between **registration approval** and **payment verification**.
- All important actions have an audit trail.
- Event-level permissions enforced on the server.
- Design for growth, but keep the first release achievable.
- Prefer reliable, well-tested workflows over many unfinished features.

## 3. Scope and Event Categories

### 3.1 Supported categories `[CONFIRMED]`

1. Seminar
2. Workshop
3. Conference
4. Training Session
5. Department Tour
6. Cultural Program

Categories may be stored in the database or managed through controlled configuration so administrators can manage them without code changes, *if included in approved scope* `[OPEN — dynamic vs fixed config]`.

### 3.2 Explicitly excluded categories `[CONFIRMED]`

Sports Event, Programming Competition, Hackathon, Farewell Program, Educational Study Tour, Orientation Program, Freshers' Reception, Career Fair, Other University Activities. Do not reintroduce without product-owner approval. A **Department Tour** is its own module; do not create a separate "Educational Study Tour" category.

## 4. Users and Product Surfaces

### 4.1 Student / Participant mobile app `[CONFIRMED]`

Sign in securely; browse/search published events; filter by category, department, date, availability; view full event details; register; complete event-specific forms; upload required documents; submit manual payment info + proof; track registration and payment status separately; view confirmed registrations + QR tickets; view announcements/notifications; show QR at check-in; view attendance history; access certificates; submit feedback; view department-tour itinerary/logistics.

### 4.2 Admin & Organizer web dashboard `[CONFIRMED]`

Permission-based dashboard; manage users/departments where authorized; create/edit/submit/approve/publish/cancel/archive events per role; configure registration forms and capacity; review registrations; configure fees and manual payment instructions; review/verify payments; assign organizers, committees, volunteers; manage schedules, speakers, venues, announcements; scan QR or manual attendance; view/export event reports; manage certificates/feedback; review audit history.

### 4.3 Shared API `[CONFIRMED]`

Both clients use one versioned API. The backend is the source of truth for authentication, authorization, event publication/visibility, registration eligibility/status, payment status, ticket validity, attendance, certificate validity, and audit records. Business rules must not be duplicated in clients.

## 5. Roles `[CONFIRMED]`

Super Admin, Department Admin, Faculty/Event Organizer, Student, Committee Member, Volunteer, Guest/External Participant. Detailed scopes and the permission matrix are in [ROLE-PERMISSIONS.md](ROLE-PERMISSIONS.md).

**Authorization principles `[CONFIRMED]`:** authentication ≠ authorization; a valid login grants nothing by itself; scope by role + department + event assignment + explicit permission; deny by default.

## 6. Functional Modules

Module inventory and responsibilities are in [ARCHITECTURE.md](ARCHITECTURE.md). Product-level capabilities `[CONFIRMED]` from `PROJECT_CONTEXT.md` §5:

| Area | Summary |
|---|---|
| Authentication & user management | Login/logout, token lifecycle + rotation, password hashing/change/reset, profile, activation, provisioning, roles, department association, identity fields. |
| Department & organization | Departments, department admins, scoped users/events, cross-department isolation. |
| Event categories | Seed six categories; optional activation control; exclude banned categories. |
| Event management | Full lifecycle, rich event data, approval/publication, cancellation, history preservation. |
| Registration | Individual (group if enabled), custom forms, documents, eligibility, capacity, deadlines, approval, waiting list (if enabled), cancellation/withdrawal, status history. |
| Manual payments | Per-event config, submission + proof, verification with reasons, duplicate detection, history preservation. No gateway. |
| Department tours | Destination, itinerary, dates, payment config, consent, participants, transport, groups, supervisors, attendance. |
| Committees | Types, membership, leads, responsibilities, tasks, restricted access. |
| QR attendance | Secure opaque token tickets, event-scoped check-in, duplicate prevention, manual fallback, correction history. |
| Schedule & sessions | Multiple sessions, ordering, valid time ranges. |
| Speakers & guests | Profiles, designation, bio, photo, link to sessions. |
| Notifications & announcements | Event/registration/payment/reminder/committee notifications; in-app first. |
| Reports & exports | Registrations, participants, payments, refunds, attendance, tours, committees, certificates; permission-safe exports. |
| Certificates | Templates, PDF generation, unique ID, verification, issue/revoke/reissue, eligibility. |
| Feedback | Configurable questions, optional anonymity, eligibility limits, summaries. |
| Media & documents | Cover images, attachments, consent forms, secure upload/access, managed object storage. |
| Dashboard & analytics | Role-specific summaries that never leak cross-department/event data. |
| Search, filters, history | Event search/filter, participant search, pagination, audit views. |
| System admin & audit | Config, roles/permissions, activation control, audit log; never log secrets. |

## 7. MVP vs Post-MVP

`PROJECT_CONTEXT.md` §11 warns the full scope exceeds a 10-day sprint. Below is the scoping decision, labeled by confidence.

### 7.1 10-Day MVP priority `[CONFIRMED]`

1. Project foundation and environment configuration.
2. Database schema and migrations for core entities.
3. Authentication and authorization.
4. User and department management.
5. Event categories and event lifecycle.
6. Registration and capacity enforcement.
7. Manual payment configuration, submission, review, and history.
8. QR ticket generation and attendance check-in.
9. Basic organizer/admin operations.
10. API documentation and critical integration tests.

**Basic client integration required:** the backend must be exercised by at least one real client flow or API integration test. Untested endpoints are not complete.

### 7.2 MVP module status `[PROPOSED]`

| Module | MVP status |
|---|---|
| auth, users, departments, event-categories, events, registrations, payments, attendance | **In MVP** |
| committees | **MVP subset** — committees, members, leads, tasks with status; not full workflow automation |
| notifications | **Basic** — in-app notifications + announcements only |
| reports | **Basic** — counts, participant list, payment summary, attendance summary; CSV exports |
| media | **In MVP if Cloudinary credentials exist** `[OPEN]` — required for payment proof |
| tours | **Foundation only** — reuse shared event/registration/payment; advanced logistics post-MVP |
| certificates | **Post-MVP** |
| feedback | **Post-MVP** |

### 7.3 Post-MVP / next release `[CONFIRMED]`

Advanced tour logistics (buses, seat allocation); full committee/task workflows; certificates + public verification; push notifications (FCM); advanced sessions/speakers; feedback/evaluation; advanced analytics/exports; rich media/document workflows; refund tracking enhancements; operational monitoring, load testing, backup-restore drills, security review.

## 8. Critical Acceptance Checks `[CONFIRMED]`

A feature is "done" only when its rules are documented, input is validated, auth/authz enforced, constraints/transactions considered, success and failure handled, tests written **and run**, API docs updated, sensitive data protected, integration verified, and limitations documented.

Critical MVP checks (from §15):

- Unauthorized users cannot access protected endpoints.
- Users cannot access another department's or event's restricted data.
- Organizers cannot verify payments for unassigned events.
- Duplicate registrations are prevented per event rules.
- Capacity cannot be exceeded via concurrent requests.
- Duplicate payment references are detected per configured policy.
- Previous payment evidence and review decisions remain auditable.
- Registration is not confirmed before all required conditions are met.
- QR tokens do not expose personal information.
- Invalid/revoked/wrong-event/already-used tickets cannot be checked in.
- Concurrent scans cannot create duplicate attendance.
- Private proof files are not publicly accessible.
- API errors do not expose secrets or stack traces in production.

## 9. Out of Scope / Forbidden Without Approval `[CONFIRMED]`

- Any automatic payment gateway or merchant-account integration. Payments are manual.
- Any claim that a payment was automatically received from an MFS provider.
- The excluded event categories.
- Microservices, Kubernetes, Redis, queues, or distributed infrastructure for the initial release.
- Public self-registration (unless account provisioning policy approves it) `[OPEN]`.

## 10. Non-Functional Requirements `[CONFIRMED]`

- **Security:** hashed passwords; short-lived access tokens; rotated/revoked refresh tokens; Helmet, CORS, rate limiting; full input validation; IDOR protection; secrets out of source control; HTTPS in deployment; no sensitive data in logs/errors.
- **Data integrity:** FK + indexes; unique constraints for genuine uniqueness; transactions for multi-record operations; race protection for capacity, attendance, and payment references; history preserved.
- **File security:** validate MIME/extension/size/purpose; server-controlled paths; private access for sensitive files.
- **Auditability:** actor, action, target, timestamp, safe change summary, outcome — never passwords/tokens/documents.

## 11. Unresolved Decisions

All `[OPEN]` items are tracked centrally in [DECISIONS.md](DECISIONS.md). Anything blocking the MVP critical path is re-listed there with the prompt/day it gates.
