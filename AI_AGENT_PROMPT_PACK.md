# AI Coding Agent Prompt Pack
## University Event & Seminar Management System

**Purpose:** A step-by-step prompt guide for building the backend first, then planning the mobile app and admin dashboard. Keep this file beside `PROJECT_CONTEXT.md` in the repository root.

**Repository:** `university-event-api`  
**Primary context:** `PROJECT_CONTEXT.md`  
**Stack:** Node.js, Express 5, JavaScript ES Modules, PostgreSQL, Prisma, Zod.

These prompts are tool-agnostic and can be used with Claude Code, Cursor, Codex, or another coding agent. Copy and paste them one at a time. Do not paste the whole document at once.

---

## How to use this file

1. Put `PROJECT_CONTEXT.md` and this file in the repository root.
2. Start with Prompt 01.
3. Review each result before moving to the next prompt.
4. Respect every approval gate, especially ERD, permissions, API contracts, and database migrations.
5. Commit working changes after each major phase.
6. Record confirmed decisions in `docs/DECISIONS.md`.
7. If a requirement is unclear, ask for clarification instead of allowing the agent to invent a rule.

## Global rules

Every prompt is subject to these rules:
- Read `PROJECT_CONTEXT.md` and relevant project docs before working.
- Inspect the current repository before changing files.
- Use JavaScript ES Modules, not TypeScript.
- Use PostgreSQL and Prisma.
- Use a modular monolith; do not introduce microservices.
- Do not invent university policies, payment rules, or role permissions.
- Enforce authorization on the backend, not just in the frontend.
- Never store secrets in source control.
- Add tests for critical business and security behavior.
- Run tests and report actual results; never claim unrun tests passed.
- Avoid unrelated refactors and unnecessary dependencies.
- Keep documentation aligned with implemented behavior.
- Do not claim a feature is complete until it is implemented, tested, and integrated.

---

# Phase 0 — Understand and plan

## Prompt 01 — Understand the project (NO CODE CHANGES)

```text
Read PROJECT_CONTEXT.md completely.

Do not implement anything and do not modify files yet.

Inspect the repository structure, package.json, existing code, documentation, configuration, and Git status if available.

Prepare a report containing:
1. Your understanding of the product and its user roles.
2. The backend modules and each module's responsibility.
3. A proposed modular-monolith architecture.
4. A proposed backend folder structure.
5. The key workflows: event publication, registration, manual payment, payment verification, ticket issuance, and QR check-in.
6. Security and data-integrity risks.
7. Unresolved decisions from PROJECT_CONTEXT.md.
8. A practical 10-day backend-first plan.
9. Conflicts between the repository and PROJECT_CONTEXT.md.

Clearly label confirmed requirements, assumptions, and blockers. Do not guess university policies.

Do not create or edit files. End with the decisions that need product-owner approval.
```

## Prompt 02 — Create project documentation

```text
Based on PROJECT_CONTEXT.md and the reviewed project understanding, create the initial documentation. Do not write application code yet.

Create or update:
- README.md
- docs/PRD.md
- docs/ARCHITECTURE.md
- docs/WORKFLOWS.md
- docs/ROLE-PERMISSIONS.md
- docs/DEVELOPMENT-PLAN.md
- docs/DECISIONS.md

Requirements:
1. PROJECT_CONTEXT.md remains the top-level product source of truth.
2. Distinguish confirmed requirements, proposed designs, and unresolved decisions.
3. Document module boundaries and responsibilities.
4. Document role scopes: system, department, event, and committee assignment.
5. Document separate registration and payment state machines.
6. Document manual MFS payment and QR check-in workflows.
7. Separate MVP and post-MVP scope.
8. Do not invent missing policies.

Summarize each file created and list unresolved decisions. Do not implement application code.
```

## Prompt 03 — Design the database ERD (NO MIGRATIONS)

```text
Design the PostgreSQL data model using PROJECT_CONTEXT.md and approved project documents.

Do not edit Prisma schema or create migrations yet.

Prepare docs/ERD.md with:
1. Mermaid ERD.
2. Data dictionary for every proposed entity.
3. Primary/foreign keys, relationships, unique constraints, and indexes.
4. User, role, permission, department, and event-assignment relationships.
5. Event lifecycle and approval history.
6. Registration, custom form fields, answers, documents, and status history.
7. Event payment configuration, submissions, proof files, review decisions, and refund records.
8. Ticket, hashed QR token, attendance, and correction history.
9. Committee, membership, task, and audit-log design.
10. MVP vs post-MVP entities.
11. Concurrency and integrity risks.

Mandatory design considerations:
- Registration status and payment status are separate.
- Payment resubmissions preserve old submissions and decisions.
- QR payload does not expose personal data; store token hashes where feasible.
- Prevent duplicate registrations, duplicate payment references under a provider-aware policy, and duplicate attendance.
- Payment proof is private.
- Avoid unnecessary entities and overengineering.

List assumptions and business decisions requiring approval. Wait for review before implementing schema.
```

## Prompt 04 — Finalize role and permission design

```text
Review docs/ROLE-PERMISSIONS.md and docs/ERD.md.

Prepare a detailed permission matrix for:
- Super Admin
- Department Admin
- Faculty / Event Organizer
- Student
- Committee Member
- Volunteer
- Guest / External Participant

For each action specify:
- Allowed role(s).
- Scope: global, department, event, or assignment.
- Whether ownership/assignment is required.
- Whether an audit log is required.
- Additional conditions.

Cover user/department administration, event lifecycle, registration review, participant data, payment configuration, payment verification, proof-file access, committees/tasks, QR/manual attendance, reports/exports, certificates, and feedback.

Do not assume a Department Admin can access every department or an Organizer can access every event. Deny by default when a permission is unclear.

Update the document with proposals clearly marked as proposals. List unresolved policy decisions. Do not implement authorization yet.
```

## Prompt 05 — Design the API contract (NO ENDPOINT IMPLEMENTATION)

```text
Using the approved ERD and permission matrix, design the REST API contract.

Create:
- docs/API-CONTRACT.md
- docs/STATE-TRANSITIONS.md

For every endpoint document:
- HTTP method and path.
- Purpose.
- Authentication requirement.
- Permission and scope.
- Path/query/body parameters.
- Validation rules.
- Success response example.
- Error responses and status codes.
- Pagination/filtering behavior.

Cover MVP APIs:
1. Authentication and sessions.
2. Users and departments.
3. Event categories and events.
4. Registration.
5. Manual payment and verification.
6. Tickets and attendance.
7. Basic organizer/committee operations.
8. Basic dashboard/report endpoints.

Use `/api/v1`. Define event, registration, payment, and attendance state transitions. Identify transaction and idempotency requirements.

Do not invent missing business rules. Wait for review before implementation.
```

---

# Phase 1 — Backend foundation

## Prompt 06 — Initialize the backend

```text
Implement the approved backend foundation.

Stack:
- Node.js
- Express.js 5
- JavaScript ES Modules
- PostgreSQL
- Prisma
- Zod
- Pino
- Helmet
- Configurable CORS
- Rate limiting

Tasks:
1. Inspect and preserve useful existing work.
2. Initialize/update package.json and scripts.
3. Create the approved folder structure.
4. Create Express app and server entry points.
5. Add environment loading and validation.
6. Add centralized error and not-found handling.
7. Add structured request logging with sensitive-field redaction.
8. Add security middleware and configurable CORS.
9. Add `/api/v1/health`.
10. Establish a consistent response/error format.
11. Create `.env.example` with placeholders only.
12. Ensure `.env` and secrets are Git-ignored.
13. Configure a test runner and add a health endpoint test.
14. Update README setup instructions.

Do not implement business modules yet. Do not add Redis, queues, Kubernetes, or unnecessary infrastructure.

Run install, lint if configured, and tests. Report exact commands and actual results.
```

## Prompt 07 — Prisma and PostgreSQL setup

```text
Set up Prisma and PostgreSQL based on the approved ERD.

Before editing, compare the ERD with the current repository and report mismatches.

Tasks:
1. Configure Prisma using a compatible version.
2. Read database connection from environment variables.
3. Implement approved MVP models, relations, enums, constraints, and indexes.
4. Keep post-MVP models out unless required for core relationships.
5. Seed only approved system roles and the six approved event categories.
6. Make seed execution safe to rerun.
7. Never seed production with demo users or known passwords.
8. Add migration and Prisma scripts.
9. Add a database connection check.
10. Update ERD documentation for approved implementation clarifications.

Do not silently change business rules. Do not run destructive database commands against a real/production database. Explain schema deviations before applying them. Run Prisma validation and generation; if a development DB is available, apply migrations only after schema approval and verify the result.
```

## Prompt 08 — Shared utilities and validation

```text
Implement shared utilities and middleware only; do not implement business modules.

Include:
- Zod validation middleware for body, query, and params.
- Centralized application error handling.
- Express 5-compatible async error handling.
- Pagination and safe sorting helpers.
- Consistent response helpers if useful.
- Pino logging with sensitive data redaction.
- Request ID handling if appropriate.
- Environment configuration validation.
- Reusable authorization helper interfaces without hardcoding business permissions.

Add unit tests. Avoid creating a generic framework or unnecessary abstractions. Update architecture documentation.
```

---

# Phase 2 — Authentication and access control

## Prompt 09 — Authentication and sessions

```text
Implement authentication according to the approved API contract.

Required:
- Login and logout.
- Access-token verification.
- Refresh-token rotation and revocation.
- Secure password hashing using the approved algorithm.
- Authenticated password change.
- Authentication middleware.
- Rate limits for login and sensitive endpoints.

Security:
- Never store plaintext passwords.
- Never store raw refresh tokens if the approved design uses hashed tokens.
- Never return password hashes or tokens in profile responses.
- Validate all inputs with Zod.
- Use safe authentication error messages.
- Protect against brute-force attempts.
- Keep secrets in environment variables.

Do not implement public self-registration unless explicitly approved. Follow the confirmed account-provisioning policy.

Test valid/invalid login, expired and invalid tokens, refresh rotation, token reuse/revocation, logout, and rate limiting where practical. Update API documentation and report exact test results.
```

## Prompt 10 — Authorization and scope enforcement

```text
Implement authorization based on the approved docs/ROLE-PERMISSIONS.md.

Requirements:
1. Centralize permission definitions or lookup.
2. Support role-based permissions.
3. Enforce department scope.
4. Enforce event assignment scope.
5. Enforce committee/volunteer assignment scope where applicable.
6. Avoid scattered role-name checks in controllers.
7. Deny by default if permission or scope is missing.
8. Protect users' private data.
9. Add reusable authorization middleware/service functions.
10. Test allowed and denied access for all relevant roles and scopes.

Do not grant access based on frontend visibility. An organizer does not automatically access all events. A department admin does not automatically access every department.

If the data model cannot support an approved rule, stop and propose the smallest schema change before implementation.
```

## Prompt 11 — Users and departments

```text
Implement approved users and departments functionality:
- User profile read/update.
- Authorized user listing and filtering.
- User activation/deactivation.
- Role assignment by authorized admins.
- Department create/update/list if approved.
- Department-scoped user access.
- Account provisioning according to confirmed university policy.

Validate all input. Prevent unauthorized role escalation and protected-field modification. Add pagination. Audit sensitive user, role, and department changes. Add tests for permissions, validation, and department isolation.

Do not create arbitrary default users. Update API documentation.
```

---

# Phase 3 — Events and registration

## Prompt 12 — Event categories and event management

```text
Implement event category and event management using the approved API contract.

The initial categories are exactly:
- Seminar
- Workshop
- Conference
- Training Session
- Department Tour
- Cultural Program

Do not add categories explicitly excluded in PROJECT_CONTEXT.md.

Implement approved workflows:
- Create/edit draft.
- Submit for approval if required.
- Approve/reject according to policy.
- Publish.
- Update published event under permitted rules.
- Close registration.
- Cancel.
- Complete/archive.
- Public event discovery and authorized management listing.

Enforce department/event scope. Validate dates and deadlines. Preserve approval/status history. Add filters, pagination, and stable sorting. Test lifecycle transitions and access control.

Do not invent approval policy. If unresolved, implement only the approved portion and report the blocker. Update state-transition and API docs.
```

## Prompt 13 — Registration management

```text
Implement registration based on the approved registration policy.

Include:
- Individual registration.
- Event-specific form fields and validation.
- Eligibility checks.
- Registration opening/closing checks.
- Capacity enforcement.
- Duplicate registration prevention.
- Review/approval/rejection if configured.
- Waiting list only if approved.
- Cancellation/withdrawal only according to policy.
- Registration status history.

Critical:
- Registration status and payment status are separate.
- For self-registration, derive the user from authenticated context, not a client-supplied user ID.
- Prevent overbooking under concurrent requests using transactions and suitable constraints/locking.
- Define unique registration rules correctly.
- Do not confirm paid registration merely because a registration row exists.
- Test duplicate registration, capacity boundaries, concurrent registration where practical, invalid forms, and unauthorized access.

Update API and state-transition docs.
```

---

# Phase 4 — Manual payments

## Prompt 14 — Payment configuration and submission

```text
Implement manual event payment configuration and participant payment submission.

There is no merchant account or automatic payment gateway. Students pay outside the platform and submit proof for manual review.

Methods:
- bKash
- Nagad
- Rocket
- Other MFS
- Bank transfer only if enabled

Implement approved configuration:
- Free/paid event.
- Registration fee in BDT.
- Payment deadline.
- Enabled methods.
- Receiver number/account and account type where applicable.
- Instructions.
- Proof requirement.
- Assigned verifiers.

Student submission may include:
- Method, amount, sender account, receiver account if needed, transaction reference, payment date/time, proof file, and note.

Requirements:
- Verify paid event and payment window.
- Verify authenticated user owns the registration.
- Validate amount according to approved policy.
- Validate file type and size.
- Store proof privately.
- Detect duplicate references using the approved provider-aware strategy.
- Preserve submission history.
- Never claim automatic MFS verification.
- Test invalid method/amount/deadline, duplicate reference, wrong owner, and unsafe file uploads.

Do not implement review decisions in this prompt. Update API docs.
```

## Prompt 15 — Payment review and refund records

```text
Implement manual payment review.

Actions:
- Verify/approve.
- Reject with reason.
- Request resubmission with reason.
- Add review note.
- Record verifier and timestamp.
- Record refund details/status if approved.

Statuses:
- Unpaid
- Submitted
- Under Review
- Verified
- Rejected
- Resubmission Required
- Refunded

Requirements:
1. Only assigned authorized verifiers can review an event's payments.
2. Enforce valid state transitions.
3. Preserve every submission and decision in history.
4. New submissions must not overwrite old evidence.
5. Recalculate registration confirmation according to event policy and payment requirement.
6. Free events bypass payment verification.
7. Refunds are records only; money is sent manually outside the platform.
8. Protect proof access and audit sensitive actions.
9. Use transactions for payment decisions and related registration changes.

Test unauthorized verifier, approval, rejection, resubmission, history preservation, free events, refunds, and registration confirmation. Never claim automatic bKash/Nagad/Rocket integration.
```

---

# Phase 5 — QR tickets and attendance

## Prompt 16 — Secure ticket generation

```text
Implement ticket issuance only for registrations that satisfy approved confirmation rules.

Requirements:
- Generate a cryptographically secure, unpredictable random token.
- QR payload contains only an opaque token or appropriately designed opaque ticket URL.
- Never put student ID, phone, email, payment details, or personal data in QR.
- Store a token hash where feasible.
- Bind ticket to one registration and event.
- Support revocation/reissue according to approved rules.
- Do not issue tickets for unconfirmed registrations.
- Return minimum required ticket information.
- Never expose stored token hashes.

Test token uniqueness, unconfirmed registrations, event binding, revoked tickets, and safe response payloads. Update API docs.
```

## Prompt 17 — QR check-in and manual attendance

```text
Implement event-scoped attendance.

Requirements:
- Only authorized staff assigned to the event can check in participants.
- Validate opaque QR token securely.
- Validate ticket, event, registration status, revocation, and check-in window.
- Prevent duplicate check-in.
- Record checker, timestamp, and method (QR/MANUAL).
- Support manual fallback only for authorized staff.
- Preserve attendance correction history.
- Use transaction and unique constraint to prevent concurrent duplicate attendance.
- Do not expose unnecessary participant data in scanner responses.
- Staff assigned to one event cannot check in tickets for another event.

Test valid/invalid token, wrong event, revoked ticket, unconfirmed registration, duplicate/concurrent scans, unauthorized staff, and manual attendance. Update API and state-transition docs.
```

---

# Phase 6 — Supporting modules

## Prompt 18 — Committee and task management

```text
Implement the approved MVP subset of committee management.

Support:
- Event committees.
- Committee lead and member assignment.
- Responsibilities.
- Tasks with title, description, assignee, due date, and status.
- Task status updates and notes.
- Access only to permitted event/committee information.

Use least-privilege access. Committee membership must not grant broad event administration rights. Audit membership assignments and sensitive task changes. Test cross-event access denial.
```

## Prompt 19 — Department tour foundation

```text
Implement only the approved department-tour foundation, reusing shared event, registration, and payment modules.

Potential tour-only data:
- Destination and itinerary.
- Tour dates/times.
- Consent requirement.
- Supervisors/faculty contacts.
- Participant groups.
- Transport and vehicle details.
- Seat allocation if approved.
- Tour announcements.

Do not duplicate event registration/payment logic. Keep tour-specific data in an extension/module. If complex bus/seat logistics are not approved for MVP, document them as post-MVP.
```

## Prompt 20 — Notifications and announcements

```text
Implement approved basic notifications and event announcements. Start with in-app notifications if that is the MVP decision.

Support relevant event, registration, and payment notifications with recipient targeting. Users can read only their own notifications unless an explicitly authorized admin function applies.

Core registration, payment, and attendance correctness must never depend on notification delivery. Push/FCM may remain post-MVP. Test recipient authorization.
```

## Prompt 21 — Basic reports and exports

```text
Implement approved MVP reports:
- Event registration counts by status.
- Authorized participant list.
- Payment submission and verification summary.
- Attendance summary.
- Committee task summary if implemented.

Enforce the same event/department permissions as normal endpoints. Paginate large datasets. Export only approved fields. Prevent spreadsheet formula injection in CSV/Excel exports. Test permission boundaries and export content.
```

---

# Phase 7 — Integration, quality, and release

## Prompt 22 — End-to-end integration review

```text
Review the complete backend integration. Trace routes, middleware, services, Prisma models, and tests for:
1. Login and refresh.
2. Event creation, approval, and publication.
3. Event discovery and registration.
4. Paid registration and manual payment submission.
5. Payment review, rejection/resubmission, and verification.
6. Registration confirmation and ticket issuance.
7. QR check-in and duplicate prevention.
8. Manual attendance fallback.

Find missing endpoints, broken transitions, inconsistent responses, missing authorization, incomplete transactions, inefficient queries, missing indexes, private-data leaks, and missing tests.

First report findings by severity (Critical/High/Medium/Low), with file references and suggested fixes. Do not perform a broad rewrite. Wait for approval before large changes.
```

## Prompt 23 — Security and authorization audit

```text
Conduct a focused security review.

Check:
- Authentication bypass.
- Broken object-level authorization / IDOR.
- Role escalation.
- Department/event scope bypass.
- Unauthorized payment verification.
- Private proof-file exposure.
- Password and refresh-token handling.
- Rate limiting, CORS, security headers.
- Input validation and mass assignment.
- Sensitive logs/errors.
- File upload validation.
- QR token predictability/information disclosure.
- Registration/payment/attendance race conditions.

First produce prioritized findings with safe reproduction steps. Fix only within the approved remediation scope. Add regression tests for every fix. Do not declare the application secure merely because middleware exists.
```

## Prompt 24 — Test-suite review

```text
Review and improve automated tests for:
- Authentication and refresh lifecycle.
- Role and scope authorization.
- Event lifecycle.
- Registration eligibility and capacity.
- Duplicate registration.
- Manual payment and duplicate reference detection.
- Payment review history/resubmission.
- Registration confirmation rules.
- Ticket generation and validation.
- Duplicate/concurrent attendance.
- Private file access.
- Report/export permission boundaries.

Use the selected test runner and Supertest. Use an isolated test database. Never run destructive test setup against production.

Run the full suite and report exact commands, pass/fail/skip counts, known gaps, flaky tests, and whether a real test database was used. Do not fabricate coverage figures.
```

## Prompt 25 — API documentation and handover

```text
Prepare backend developer handover.

1. Ensure Swagger/OpenAPI matches implemented endpoints.
2. Verify request/response examples.
3. Document authentication and refresh flow.
4. Document permission/scope requirements.
5. Document errors and validation.
6. Document file upload and private-file access.
7. Document pagination/filtering.
8. Update README and .env.example.
9. Update DEVELOPMENT-PLAN.md and DECISIONS.md.
10. List implemented, partial, and not-implemented features.

Never document planned features as implemented. Do not include real secrets or personal data.
```

## Prompt 26 — Deployment readiness

```text
Prepare a deployment-readiness plan. Do not deploy or run destructive commands without explicit approval.

Review:
- Production environment variables.
- Database migration strategy.
- CORS origins and HTTPS.
- Logging/redaction and rate limits.
- Health/readiness checks.
- Database backup and restore.
- File storage and access controls.
- Graceful shutdown and process management.
- Monitoring and alerting.
- Rollback plan.

Provide deployment architecture, environment checklist, safe migration procedure, backup/restore checklist, smoke tests, rollback plan, and production blockers.

Do not call the system production-ready without security review, verified backup restoration, and operational testing.
```

---

# Phase 8 — Plan the client applications after the API is stable

## Prompt 27 — Mobile app integration plan

```text
Read PROJECT_CONTEXT.md, docs/API-CONTRACT.md, and the implemented backend.

Do not build UI yet. Create an integration plan for React Native + Expo + JavaScript.

Include:
- Screen map and navigation.
- Authentication/session handling.
- API client architecture.
- TanStack Query server-state strategy.
- Local UI state.
- Student event discovery and details.
- Registration and custom forms.
- Payment instructions and proof submission.
- Registration/payment status.
- QR ticket display.
- QR scanning only for permitted staff.
- Notifications, attendance history, certificates.
- Loading, empty, error, and offline states.
- Existing API endpoints required by each screen.

List missing endpoints separately for approval. Do not invent contracts.
```

## Prompt 28 — Admin dashboard integration plan

```text
Read PROJECT_CONTEXT.md, docs/API-CONTRACT.md, and the implemented backend.

Do not build UI yet. Create a Next.js + JavaScript admin dashboard integration plan.

Include:
- Role-aware navigation.
- Authentication/session handling.
- Dashboard layouts.
- User/department management.
- Event creation, editing, approval, publication.
- Registration review.
- Manual payment verification.
- Committee/task management.
- QR attendance operations.
- Reports/exports.
- Audit/history views.
- Loading, empty, error, and permission-denied states.

Map each screen to existing API endpoints. List missing endpoints separately for approval. Never bypass backend authorization with frontend-only role checks.
```

---

# Execution order and approval gates

| Order | Prompt | Review gate |
|---:|---|---|
| 1 | Prompt 01 — Project understanding | Review report |
| 2 | Prompt 02 — Documentation | Review docs |
| 3 | Prompt 03 — ERD | **Approve ERD** |
| 4 | Prompt 04 — Permissions | **Approve permission matrix** |
| 5 | Prompt 05 — API contract | **Approve API contract** |
| 6 | Prompt 06 — Backend foundation | Review code/tests |
| 7 | Prompt 07 — Prisma/database | **Approve schema/migrations** |
| 8 | Prompt 08 — Shared utilities | Review tests |
| 9 | Prompt 09 — Authentication | Review security/tests |
| 10 | Prompt 10 — Authorization | **Review scope tests** |
| 11 | Prompt 11 — Users/departments | Review |
| 12 | Prompt 12 — Events | Review |
| 13 | Prompt 13 — Registration | **Review concurrency tests** |
| 14 | Prompt 14 — Payment submission | Review |
| 15 | Prompt 15 — Payment verification | **Review history and permissions** |
| 16 | Prompt 16 — Ticket generation | Review |
| 17 | Prompt 17 — Attendance | **Review duplicate/concurrency tests** |
| 18–21 | Supporting modules | Review each |
| 22–26 | Integration, security, tests, handover, deployment | **Release gate** |
| 27–28 | Client application planning | Start separate client repos |

## 10-day priority reminder

A 10-day delivery is aggressive. Prioritize:
1. Authentication and authorization.
2. Users and departments.
3. Event lifecycle.
4. Registration and capacity protection.
5. Manual payment submission and verification history.
6. QR tickets and attendance.
7. Critical tests and API documentation.

If time is short, defer advanced tour logistics, full committee workflows, certificates, push notifications, feedback, and advanced analytics. Do not cut security, permission checks, payment history, or data-integrity protections.

**Never paste all prompts at once.** Run one prompt, inspect the result, approve it, test it, and commit the working phase before moving forward.
