# University Event & Seminar Management System

## Master Project Context & Product Requirements

**Document purpose:** This is the primary source of truth for AI coding
agents, developers, designers, and reviewers working on this project.
Read this document before proposing architecture, changing the database,
implementing features, or modifying existing code.

**Project status:** Planning / backend-first implementation\
**Initial delivery target:** 10-day MVP sprint\
**Primary institution:** Khwaja Yunus Ali University (KYAU)\
**Product type:** University-wide event, seminar, workshop, conference,
training, and department-tour management platform

------------------------------------------------------------------------

# 1. Product Vision

Build a reliable, secure, mobile-first university event management
platform that allows students to discover university events, register,
submit manual payment evidence when required, receive event tickets, and
participate in events. Faculty members and organizers should be able to
create and manage events, review registrations and payments, manage
committees, and record attendance. Department administrators and super
administrators should have institution-level oversight, reporting, and
access control.

The system will have: 1. A **Student / Participant Mobile App**. 2. An
**Admin & Organizer Web Dashboard**. 3. A shared **Backend REST API**.
4. A **PostgreSQL database**.

The mobile app and web dashboard must use the same backend API. Backend
contracts and authorization rules must be designed consistently so that
both clients can be developed independently.

## Product principles

-   Secure by default; never trust client-side validation or role
    claims.
-   Simple workflows for students, faculty, and event organizers.
-   Modular, maintainable code without unnecessary architectural
    complexity.
-   Clear separation between registration approval and payment
    verification.
-   All important actions must have an audit trail.
-   Event-level permissions must be enforced on the server.
-   Design for future growth, but keep the initial release achievable.
-   Prefer reliable, well-tested workflows over a large number of
    unfinished features.

------------------------------------------------------------------------

# 2. Scope and Event Categories

## 2.1 Supported event categories

Use these categories as the initial supported list:

1.  Seminar
2.  Workshop
3.  Conference
4.  Training Session
5.  Department Tour
6.  Cultural Program

Categories should be stored in the database or managed through a
controlled configuration so administrators can manage them without
changing application code, if that is included in the approved
implementation scope.

## 2.2 Explicitly excluded categories

Do not add the following as separate event categories:

-   Sports Event
-   Programming Competition
-   Hackathon
-   Farewell Program
-   Educational Study Tour
-   Orientation Program
-   Freshers' Reception
-   Career Fair
-   Other University Activities

Do not reintroduce these categories unless the product owner explicitly
changes this requirement.

A department tour is a supported dedicated module/category. Do not
create a separate "Educational Study Tour" category.

------------------------------------------------------------------------

# 3. Applications and User Experience

## 3.1 Student / Participant Mobile App

Primary users: - Students - Eligible external participants or guests for
public events, if enabled

Main capabilities: - Sign in securely. - View and search published
events. - Filter by category, department, date, and availability. - View
event details, venue, schedule, speakers, fee, registration deadline,
and organizer information. - Register for an event. - Complete
event-specific registration forms. - Upload required documents where
applicable. - Submit manual payment information and proof for paid
events. - Track registration and payment status separately. - View
confirmed registrations and QR tickets. - View event announcements and
notifications. - Show QR ticket at event check-in. - View attendance
history. - Access issued certificates. - Submit event feedback when
enabled. - View department-tour itinerary and relevant logistics when
applicable.

## 3.2 Admin & Organizer Web Dashboard

Primary users: - Super Admin - Department Admin - Faculty / Event
Organizer - Committee Member - Volunteer, with restricted assigned
access

Main capabilities: - Dashboard overview based on permissions. - Manage
users and departments where authorized. - Create, edit, submit, approve,
publish, cancel, and archive events according to role. - Configure
registration forms and event capacity. - Review registrations. -
Configure event fees and manual payment instructions. - Review and
verify payment submissions. - Assign event organizers, committees, and
volunteers. - Manage event schedules, speakers, venues, and
announcements. - Scan QR tickets or use authorized manual attendance
entry. - View event-specific reports and export permitted data. - Manage
certificates and feedback when enabled. - Review audit history for
sensitive actions.

## 3.3 Shared API

Both clients must consume the same versioned API. Do not implement
business rules independently in the mobile app and web dashboard. The
backend is the source of truth for: - Authentication - Authorization -
Event publication and visibility - Registration eligibility and status -
Payment status - Ticket validity - Attendance - Certificate validity -
Audit records

------------------------------------------------------------------------

# 4. User Roles and Authorization

The initial role model includes:

1.  **Super Admin**
    -   Full system-level administration.
    -   Manage departments, users, global settings, roles, and
        permissions.
    -   View institution-wide events and reports.
    -   Manage or delegate administrative access.
2.  **Department Admin**
    -   Manage users and events within assigned department scope.
    -   Review department event requests and reports.
    -   Assign or approve authorized department-level organizers, where
        permitted.
3.  **Faculty / Event Organizer**
    -   Create and manage events within permitted scope.
    -   Manage assigned event registrations, payment configuration,
        schedules, speakers, committees, and attendance.
    -   Review event-specific reports.
4.  **Student**
    -   Browse eligible events.
    -   Register, submit payment evidence, view ticket and attendance,
        receive announcements, and access certificates.
5.  **Committee Member**
    -   Access only assigned event and committee functions.
    -   Perform tasks explicitly granted to their committee.
6.  **Volunteer**
    -   Access only assigned volunteer tasks and permitted event
        operations.
    -   No broad administrative access by default.
7.  **Guest / External Participant**
    -   Optional account type for eligible public events.
    -   Access only public event details and their own
        registration-related information.

## Authorization rules

-   Authentication and authorization are separate checks.
-   A valid login does not imply permission to access every event or
    department.
-   Enforce permissions on the backend for every protected operation.
-   Scope access by role, department, event assignment, and explicit
    permission.
-   Do not rely only on hidden buttons or frontend route guards.
-   A user assigned to one event must not automatically gain access to
    another event.
-   Committee members and volunteers must have least-privilege access.
-   Payment verification must be limited to authorized verifiers
    assigned to the relevant event.
-   Sensitive actions must record actor, action, target, timestamp, and
    relevant outcome.
-   Avoid hardcoding role checks throughout controllers. Use centralized
    authorization middleware/policies or a consistent permission
    service.

The exact permission matrix must be documented before implementation. If
a permission is unclear, do not silently grant broad access; document
the ambiguity and ask the product owner.

------------------------------------------------------------------------

# 5. Functional Modules

The complete product is expected to contain the modules below. This is
the product scope, not a promise that every advanced feature will be
completed in the first 10-day sprint.

## 5.1 Authentication and User Management

-   Login and logout.
-   Access-token and refresh-token lifecycle.
-   Refresh-token rotation and revocation.
-   Password hashing using a suitable password hashing algorithm.
-   Password change.
-   Password reset workflow, if email/SMS delivery is configured.
-   User profile.
-   User activation/deactivation.
-   Admin-created accounts or controlled account provisioning, according
    to university policy.
-   Role and permission assignment.
-   Department association.
-   Student/faculty identity fields as required.
-   Session and security event tracking where appropriate.

Do not expose password hashes, refresh tokens, or private account data
in API responses.

## 5.2 Department and Organization Management

-   Departments and their status.
-   Department-level administrators.
-   Department-scoped users and events.
-   Optional university-wide organizational units, if required.
-   Prevent unauthorized cross-department data access.

## 5.3 Event Category Management

-   Seed the six approved categories.
-   Support category activation/deactivation if managed dynamically.
-   Prevent use of excluded categories.

## 5.4 Event Management

Event lifecycle: - Draft - Submitted for approval - Approved -
Published - Registration open - Registration closed - Ongoing -
Completed - Cancelled - Archived

The implementation may use a smaller set of persisted statuses plus
derived states, but transitions must be explicit and validated.

Event data may include: - Title and description - Category -
Department - Organizer(s) - Venue / location - Start and end date/time -
Registration opening and closing time - Participant capacity - Audience
eligibility - Public/private visibility - Cover image and supporting
documents - Fee configuration - Contact details - Event schedule /
sessions - Speakers and guests - Terms, instructions, and required
consent - Publication and approval metadata

Rules: - Only authorized users can create or edit events. - Only
authorized approvers can approve or publish events. - Published event
details must be validated. - Prevent invalid date ranges and
registration deadlines. - Handle event cancellation and notify affected
participants when notification delivery is available. - Preserve
important event history.

## 5.5 Registration Management

-   Individual registration.
-   Group registration only when enabled for a specific event.
-   Event-specific custom form fields.
-   Required document upload where configured.
-   Eligibility checks.
-   Registration capacity enforcement.
-   Registration deadline enforcement.
-   Registration approval/rejection where configured.
-   Waiting list when enabled.
-   Cancellation and withdrawal rules.
-   Participant list and export.
-   Registration status history.

Registration status and payment status must be separate data concepts.

Possible registration statuses: - Pending - Submitted - Approved -
Confirmed - Rejected - Waitlisted - Cancelled - Withdrawn

Define exact transitions and whether an event uses automatic or
organizer approval.

Use database transactions and appropriate unique constraints to prevent
overbooking and duplicate registration. Do not rely on a frontend
capacity check.

## 5.6 Manual Payment Management

**Important business constraint:** The platform does not have a merchant
account or automatic payment gateway. Payments are made manually outside
the platform. The platform records payment details and proof, then an
authorized person verifies the submission.

Supported payment methods: - bKash - Nagad - Rocket - Other MFS - Bank
transfer, if enabled

Per-event payment configuration: - Free or paid event. - Registration
fee and currency (BDT). - Payment deadline. - Enabled payment methods. -
Receiver account/number. - Account type (for example, personal or
merchant only if relevant to the configured method). - Payment
instructions. - Whether proof upload is required. - Assigned payment
verifier(s).

Student payment submission may include: - Payment method. - Amount. -
Sender number/account. - Receiver number/account, where useful. -
Transaction ID (TrxID) or bank reference. - Payment date/time. -
Screenshot or other proof file. - Optional note.

Payment review actions: - Approve / verify. - Reject with reason. -
Request resubmission with reason. - Add internal review note. - Record
verifier identity and timestamp.

Payment statuses: - Unpaid - Submitted - Under Review - Verified -
Rejected - Resubmission Required - Refunded

Important rules: - Registration approval and payment verification are
separate. - A paid registration becomes finally confirmed only when all
required registration conditions are met and payment is verified. - Free
events bypass payment verification. - Detect duplicate transaction IDs.
Define a safe normalization and uniqueness strategy; do not assume all
MFS providers share the same transaction-ID format. - Preserve previous
submissions and verification history. A resubmission must not erase the
earlier evidence or decision. - Restrict proof access to the participant
and authorized event verifiers/admins. - Do not expose proof URLs
publicly. - Refunds are recorded and tracked in the system; actual money
is sent manually outside the app. - Never claim that a payment was
automatically received from an MFS provider.

## 5.7 Department Tour Management

Dedicated module for department tours: - Destination and description. -
Tour dates and itinerary. - Registration and payment configuration. -
Consent forms and required documents. - Participant list. -
Transport/logistics details. - Bus/vehicle assignment. - Seat
allocation, if required. - Group assignment. - Supervisors and
responsible faculty. - Attendance and tour-specific announcements. -
Emergency/contact information, with appropriate access control.

Tour-specific fields and workflows should extend shared event and
registration concepts where practical. Avoid duplicating the entire
event/payment/registration system.

## 5.8 Committee Management

Possible committee types: - Organizing - Registration - Transport -
Finance - Hospitality - Discipline - Media - Decoration - Technical -
Reception - Cultural - Volunteer

Capabilities: - Create committees for an event. - Assign members and
committee leads. - Define responsibilities. - Assign tasks and
deadlines. - Track task status. - Add task notes and attachments where
needed. - Restrict committee data to authorized event members.

## 5.9 QR-Based Attendance

-   Generate a secure ticket for each confirmed registration.
-   QR code contains an opaque, unpredictable token only.
-   Never put student ID, phone number, payment details, or other
    personal information directly in the QR payload.
-   Store a hash of the ticket token rather than the raw token where
    feasible.
-   QR ticket must be bound to the correct event and registration.
-   Only authorized event staff can check in participants.
-   Event-scoped check-in API.
-   Validate ticket, event, registration status, ticket revocation, and
    check-in window.
-   Prevent duplicate check-in.
-   Store who checked in the participant, when, and by which method.
-   Support authorized manual attendance fallback.
-   Maintain correction history for attendance edits.
-   Use database constraints and transactions to prevent concurrent
    duplicate check-ins.
-   Static QR with one-time check-in is acceptable for the initial
    release. Consider screenshot-sharing mitigations or dynamic QR in a
    later phase.

## 5.10 Event Schedule and Sessions

-   Multiple sessions per event.
-   Session title, description, start/end time, venue, and speaker.
-   Session ordering.
-   Prevent invalid session time ranges.
-   Optional session-level attendance in a later phase.

## 5.11 Speaker and Guest Management

-   Speaker/guest name and profile.
-   Designation and organization.
-   Biography and photo, if provided.
-   Contact details only where necessary and permission-controlled.
-   Link speakers to event sessions.

## 5.12 Notifications and Announcements

-   Event announcements.
-   Registration status updates.
-   Payment status updates.
-   Event reminders.
-   Committee/task notifications.
-   Attendance and certificate notifications.

Initial implementation may use in-app notifications. Push notifications
(for example, FCM) can be added after core workflows are stable. Do not
make core registration/payment correctness depend on push delivery.

## 5.13 Reports and Exports

Event-level and permission-scoped reports: - Registrations by status. -
Participant lists. - Payment submissions and verification outcomes. -
Refund records. - Attendance and attendance percentage. - Tour
participants and logistics. - Committee/task status. - Certificate
issuance. - CSV/Excel export where included.

Ensure exports enforce the same permissions as normal API endpoints.
Avoid exposing unnecessary personal or financial data.

## 5.14 Digital Certificates

-   Certificate templates.
-   Generate PDF certificates for eligible participants.
-   Unique certificate identifier.
-   QR or public verification page with minimal disclosed information.
-   Issue, revoke, and reissue tracking.
-   Certificate eligibility rules based on event configuration and
    attendance/participation requirements.

## 5.15 Feedback and Evaluation

-   Event feedback form.
-   Configurable questions and rating fields.
-   Optional anonymous feedback, if approved.
-   Limit submissions to eligible participants.
-   Summary reports for authorized organizers.

## 5.16 Event Media and Documents

-   Event cover images and attachments.
-   Supporting documents.
-   Consent forms and participant documents.
-   Secure upload and access rules.
-   File type and size validation.
-   Store files in managed object storage such as Cloudinary, not as
    unrestricted local server files.
-   Keep private documents private; do not expose predictable public
    URLs for sensitive files.

## 5.17 Dashboard and Analytics

Role-specific dashboard data: - Student: upcoming events, registrations,
payment status, tickets, certificates. - Organizer: assigned events,
registration totals, pending payment reviews, attendance, tasks. -
Department Admin: department events, participation, payment summaries,
event outcomes. - Super Admin: institution-wide summary and system
administration metrics.

Dashboard numbers must be calculated from authorized data and must not
leak information across departments/events.

## 5.18 Search, Filters, and History

-   Search events by title/description where appropriate.
-   Filter by category, department, date, status, and availability.
-   Search registrations and participants for authorized staff.
-   Pagination and stable sorting.
-   Audit/history views for sensitive workflows.

## 5.19 System Administration and Audit

-   System configuration.
-   Role/permission management.
-   Controlled account activation/deactivation.
-   Audit log for sensitive operations.
-   Track important changes to events, registrations, payments,
    attendance, roles, and certificates.
-   Do not log passwords, raw tokens, full payment proof contents, or
    other secrets.

------------------------------------------------------------------------

# 6. Technology Stack

Use the following stack unless the product owner explicitly approves a
change.

## Backend

-   Node.js
-   Express.js 5
-   JavaScript with ES Modules
-   PostgreSQL
-   Prisma ORM
-   Zod validation
-   JWT access tokens and refresh-token rotation
-   Argon2id or bcrypt for password hashing
-   REST API under `/api/v1`
-   Swagger / OpenAPI documentation
-   Pino for structured logging
-   Helmet, CORS configuration, and rate limiting
-   Jest or Vitest with Supertest for API tests
-   Cloudinary for file storage

## Mobile application

-   React Native
-   Expo
-   JavaScript / JSX
-   Expo Router
-   NativeWind if it fits the UI implementation
-   TanStack Query for server state
-   Zustand for local UI state where needed
-   Expo Camera for QR scanning
-   `react-native-qrcode-svg` and `react-native-svg` for QR display

## Admin web dashboard

-   Next.js
-   React
-   JavaScript where practical
-   Tailwind CSS
-   TanStack Query where appropriate

## Infrastructure

-   Managed PostgreSQL or properly managed PostgreSQL server.
-   Backend on a suitable VPS or managed application platform.
-   Admin dashboard on Vercel or equivalent.
-   Expo EAS for Android builds.
-   Environment variables for all secrets and environment-specific
    configuration.
-   Automated database backups and a tested restoration procedure before
    broad production use.

Avoid microservices, Kubernetes, and unnecessary distributed
infrastructure for the initial release. Redis, queues, and Docker are
optional and should only be introduced when a concrete requirement
justifies them.

------------------------------------------------------------------------

# 7. Backend Architecture Requirements

Use a **modular monolith**. Each business domain should be a separate
module, while all modules run in one backend application and use one
PostgreSQL database.

Suggested module boundaries:

-   auth
-   users
-   roles / permissions
-   departments
-   event-categories
-   events
-   registrations
-   payments
-   tours
-   committees
-   attendance
-   sessions
-   speakers
-   notifications
-   certificates
-   feedback
-   media
-   reports
-   audit-logs

A module may be deferred from the MVP, but its boundaries should not be
mixed into unrelated modules.

## Suggested backend structure

``` text
university-event-api/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.js
├── src/
│   ├── config/
│   ├── middlewares/
│   ├── modules/
│   │   ├── auth/
│   │   ├── users/
│   │   ├── roles/
│   │   ├── departments/
│   │   ├── events/
│   │   ├── registrations/
│   │   ├── payments/
│   │   ├── tours/
│   │   ├── committees/
│   │   ├── attendance/
│   │   ├── certificates/
│   │   ├── notifications/
│   │   └── reports/
│   ├── utils/
│   ├── docs/
│   ├── app.js
│   └── server.js
├── tests/
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

A typical module can contain: - `*.routes.js` - `*.controller.js` -
`*.service.js` - `*.repository.js` when a repository abstraction adds
value - `*.validation.js` - `*.constants.js` when needed

Do not create empty files or excessive abstraction just to match a
folder structure. Keep code cohesive and straightforward.

## Layer responsibilities

-   **Routes:** URL definitions and middleware composition.
-   **Controllers:** Parse request context, call services, and format
    responses.
-   **Services:** Business rules and orchestration.
-   **Repositories / data access:** Prisma queries when separating
    persistence is useful.
-   **Validators:** Zod request validation.
-   **Middlewares:** Authentication, authorization, validation, rate
    limits, error handling, and request context.
-   **Utilities:** Small reusable helpers only.

Do not put business logic in route files or large controllers.

------------------------------------------------------------------------

# 8. API Standards

-   Prefix all routes with `/api/v1`.
-   Use consistent resource naming and HTTP methods.
-   Validate request body, query parameters, and route parameters with
    Zod.
-   Use consistent response and error formats.
-   Use appropriate HTTP status codes.
-   Add pagination to list endpoints.
-   Add filtering and sorting only where useful.
-   Document endpoints and authorization requirements in OpenAPI.
-   Never return internal stack traces in production.
-   Do not trust user IDs, role names, prices, payment states, or
    permissions supplied by the client.
-   Derive sensitive identity and authorization context from the
    authenticated server-side session/token and database.
-   Use transactions for multi-step critical workflows.
-   Use idempotency or uniqueness protections where duplicate requests
    could cause harm.

Example response shape (adapt if a better consistent convention is
selected):

``` json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {},
  "meta": null
}
```

Example error shape:

``` json
{
  "success": false,
  "message": "Validation failed",
  "errors": []
}
```

Do not force this exact shape if an existing project convention is
already established; document and apply one convention consistently.

------------------------------------------------------------------------

# 9. Data Integrity and Security Requirements

These are mandatory design considerations, not optional polish.

## Authentication and security

-   Hash passwords with Argon2id or bcrypt using appropriate settings.
-   Use short-lived access tokens and a secure refresh-token strategy.
-   Rotate and revoke refresh tokens.
-   Never store plaintext passwords or raw refresh tokens.
-   Configure CORS for known client origins.
-   Use Helmet and rate limiting.
-   Validate all untrusted input.
-   Prevent mass assignment by explicitly selecting accepted fields.
-   Protect against insecure direct object references (IDOR).
-   Enforce server-side role, department, and event scope.
-   Keep secrets out of source control.
-   Use HTTPS in deployed environments.
-   Avoid leaking sensitive data through logs and error messages.

## Database integrity

-   Add foreign keys and appropriate indexes.
-   Use unique constraints for identities and other genuinely unique
    fields.
-   Use transactions for multi-record operations.
-   Prevent registration capacity races.
-   Prevent duplicate attendance under concurrent scans.
-   Prevent duplicate payment transaction submissions according to the
    defined provider-aware policy.
-   Preserve important status history rather than overwriting
    audit-relevant data.
-   Define deletion and archival rules before implementing destructive
    operations.

## File security

-   Validate MIME type, extension, size, and file purpose.
-   Use server-controlled storage paths/folders.
-   Restrict private file access.
-   Do not accept arbitrary remote URLs as trusted uploads.
-   Avoid exposing sensitive proof/document URLs in public event
    responses.
-   Consider malware scanning or manual review for high-risk uploaded
    documents before production use.

## Auditability

Record, as appropriate: - Actor - Action - Target entity - Target
identifier - Timestamp - Relevant before/after state or safe change
summary - Outcome

Never put passwords, access tokens, refresh tokens, or full sensitive
documents into audit logs.

------------------------------------------------------------------------

# 10. Important Business Workflows

## 10.1 Paid event registration

1.  Student opens a published event.
2.  Backend confirms event is visible and registration is open.
3.  Student submits the registration form.
4.  Backend validates eligibility, deadline, capacity, and duplicate
    registration.
5.  Registration is stored with the appropriate initial status.
6.  Student receives payment instructions configured for that event.
7.  Student sends money manually using the selected MFS/bank method.
8.  Student submits amount, sender details, transaction reference,
    date/time, and proof.
9.  Payment submission enters review.
10. An authorized verifier reviews it.
11. Verifier approves, rejects, or requests resubmission with a reason.
12. The system records the decision and history.
13. Registration becomes confirmed only when all configured registration
    conditions are satisfied and payment is verified.
14. A ticket/QR is issued only when the event's confirmation rules are
    met.

The exact registration approval policy may vary by event. Do not assume
payment verification alone approves every registration.

## 10.2 Free event registration

1.  Student submits registration.
2.  Backend validates eligibility, capacity, and deadline.
3.  The configured approval policy is applied.
4.  No payment submission is required.
5.  Ticket is issued when the registration reaches the required
    confirmed state.

## 10.3 Payment resubmission

1.  Verifier rejects or requests resubmission with a reason.
2.  Student sees the decision and instructions.
3.  Student submits corrected evidence.
4.  Previous submission and decision remain available in history.
5.  New submission is reviewed separately.
6.  Only authorized users can view the evidence.

## 10.4 QR check-in

1.  Student has a valid confirmed registration and ticket.
2.  Authorized event staff opens the event scanner.
3.  Scanner submits the opaque QR token to an event-scoped backend
    endpoint.
4.  Backend validates staff permission, ticket, event, registration,
    ticket validity, and check-in window.
5.  Backend records check-in atomically.
6.  Repeated or concurrent scans are rejected safely.
7.  Manual check-in is available only to authorized staff and is
    audited.

------------------------------------------------------------------------

# 11. MVP vs Later Releases

The full product scope is larger than a 10-day sprint. Prioritize a
usable, integrated core rather than superficially implementing every
module.

## 11.1 10-day MVP priority

**Must prioritize:** 1. Project foundation and environment
configuration. 2. Database schema and migrations for core entities. 3.
Authentication and authorization. 4. User and department management. 5.
Event categories and event lifecycle. 6. Registration and capacity
enforcement. 7. Manual payment configuration, submission, review, and
history. 8. QR ticket generation and attendance check-in. 9. Basic
organizer/admin operations. 10. API documentation and critical
integration tests.

**Basic client integration required:** The backend must be exercised by
at least one real client flow or API integration test. Do not treat
untested endpoints as complete.

## 11.2 Next release / post-MVP

Prioritize based on university feedback: - Advanced department-tour
logistics, buses, and seat allocation. - Full committee/task
workflows. - Certificates and public verification. - Push
notifications. - Advanced event sessions and speaker management. -
Feedback and evaluation. - Advanced analytics and exports. - Rich
media/document workflows. - Refund tracking enhancements. - Operational
monitoring, load testing, backup restoration drills, and security
review.

Some basic versions of these modules may be included in the MVP if time
allows, but must not compromise core security and data integrity.

------------------------------------------------------------------------

# 12. Suggested 10-Day Backend-First Plan

This is a planning baseline. Re-estimate after schema and API design are
reviewed.

  -----------------------------------------------------------------------
  Day                     Focus                   Expected outcome
  ----------------------- ----------------------- -----------------------
  1                       Requirements,           Approved project docs,
                          architecture, ERD, repo backend skeleton, DB
                          setup                   connection

  2                       Auth, users, roles,     Secure authentication
                          departments             and access control
                                                  foundation

  3                       Event categories and    Event CRUD, approval
                          event management        and publication
                                                  workflow

  4                       Registration            Forms, capacity, status
                                                  transitions, duplicate
                                                  prevention

  5                       Manual payments         Event payment config,
                                                  proof submission,
                                                  verification history

  6                       QR tickets and          Ticket issuance, secure
                          attendance              validation, atomic
                                                  check-in

  7                       Organizer/admin APIs    Usable event operations
                          and committee basics    and restricted staff
                                                  access

  8                       Reports, tour           Essential supporting
                          foundations,            endpoints, only if core
                          notifications basics    is stable

  9                       Integration tests,      Critical workflows
                          security review, bug    tested end-to-end
                          fixes                   

  10                      Deployment, API docs,   Deployable MVP
                          backup setup, handover  candidate and handover
                                                  documentation
  -----------------------------------------------------------------------

If work slips, defer lower-priority features. Do not remove
authorization, payment history, capacity protection, or duplicate
check-in protection to meet the date.

------------------------------------------------------------------------

# 13. Required Project Documentation

Maintain these documents as the project evolves:

-   `README.md` --- setup, scripts, environment variables, development
    instructions.
-   `docs/PRD.md` --- approved product requirements and scope.
-   `docs/ARCHITECTURE.md` --- modules, layers, dependencies, and key
    decisions.
-   `docs/ERD.md` --- entities, relationships, constraints, and indexes.
-   `docs/ROLE-PERMISSIONS.md` --- role/permission matrix and scope
    rules.
-   `docs/API-CONTRACT.md` --- endpoint definitions, payloads,
    responses, and errors.
-   `docs/WORKFLOWS.md` --- event, registration, payment, and attendance
    workflows.
-   `docs/DEVELOPMENT-PLAN.md` --- milestones and task status.
-   `docs/DECISIONS.md` --- significant technical/product decisions and
    rationale.
-   `docs/CHANGELOG.md` --- notable changes.

Update the relevant documentation when implementation decisions change.
Do not let documentation claim a feature exists when it has not been
implemented.

------------------------------------------------------------------------

# 14. AI Coding Agent Instructions

Any AI coding agent working on this project must follow these rules.

## Before coding

1.  Read this document fully.
2.  Read the existing repository structure and current documentation.
3.  Identify what is already implemented.
4.  Summarize the task and affected modules.
5.  Check dependencies and existing conventions before adding packages.
6.  If requirements are ambiguous or conflict with this document, ask
    for clarification or list the ambiguity. Do not invent product
    rules.
7.  For database changes, explain the proposed schema change and its
    impact before applying it when the change is significant.

## While coding

-   Work only on the requested scope.
-   Follow the existing architecture and naming conventions.
-   Prefer small, reviewable changes.
-   Do not rewrite unrelated files.
-   Do not replace working code without a reason.
-   Do not add dependencies without explaining why they are needed.
-   Do not create unnecessary abstractions.
-   Validate all untrusted inputs.
-   Enforce authorization on the server.
-   Use transactions for critical multi-step operations.
-   Keep secrets in environment variables.
-   Add or update tests for changed behavior.
-   Update API and project documentation when contracts change.
-   Do not silently change database schema, business rules, or API
    contracts.
-   Never claim a test passed unless it was actually run and passed.

## After coding

Report: 1. What was implemented. 2. Files created or modified. 3.
Database schema/migration changes. 4. API endpoints added or changed. 5.
Tests added and exact test results. 6. Commands run. 7. Known
limitations or unfinished work. 8. Any decision requiring product-owner
approval.

## Git discipline

-   Work in small logical commits.
-   Do not commit `.env`, credentials, uploaded private files, or build
    artifacts.
-   Do not force-push or rewrite shared history without approval.
-   Keep migrations in version control.
-   Use clear commit messages.

------------------------------------------------------------------------

# 15. Definition of Done

A feature is not complete merely because code has been generated.

A feature is complete when: - Its business rules are understood and
documented. - Input validation exists. - Authentication and
authorization are enforced where required. - Database constraints and
transactions are considered. - Success and failure cases are handled. -
Relevant tests are written and run. - API documentation is updated. -
Sensitive data is protected. - The implementation is integrated with the
rest of the application. - Known limitations are documented.

## Critical MVP acceptance checks

-   Unauthorized users cannot access protected endpoints.
-   Users cannot access another department's or event's restricted data.
-   Organizers cannot verify payments for unassigned events.
-   Duplicate registrations are prevented according to event rules.
-   Capacity cannot be exceeded through concurrent requests.
-   Duplicate payment references are detected according to the
    configured policy.
-   Previous payment evidence and review decisions remain auditable.
-   Registration is not confirmed before all required conditions are
    satisfied.
-   QR tokens do not expose personal information.
-   Invalid, revoked, wrong-event, or already-used tickets cannot be
    checked in.
-   Concurrent scans cannot create duplicate attendance.
-   Private proof files are not publicly accessible.
-   API errors do not expose secrets or stack traces in production.

------------------------------------------------------------------------

# 16. Open Decisions --- Must Be Confirmed Before Relevant Implementation

Do not guess these details. Record the final decisions in
`docs/DECISIONS.md`.

1.  **Account provisioning:** Will students self-register, or will
    accounts be created/imported by university administrators?
2.  **Student identity:** Which student identifier is authoritative
    (student ID, institutional email, or both)?
3.  **Email/SMS:** Is an institutional SMTP or SMS provider available?
4.  **Department structure:** What are the official department names and
    identifiers?
5.  **Event approval:** Which role approves events, and is approval
    mandatory for every department?
6.  **Registration policy:** Are registrations automatically confirmed
    or reviewed by organizers?
7.  **Group registration:** Which event types, if any, support group
    registration?
8.  **Payment policy:** Are payment methods and receiver numbers
    configured separately for each event?
9.  **Payment verification:** Which staff roles can verify payments, and
    how are they assigned?
10. **Refund policy:** Which role can record a refund, and what
    fields/statuses are required?
11. **External guests:** Are public events open to non-university
    participants?
12. **Attendance rules:** Is attendance event-wide only, or required per
    session for some events?
13. **Certificate eligibility:** Is a minimum attendance percentage
    required?
14. **File retention:** How long should payment proofs and participant
    documents be retained?
15. **Deployment:** Which hosting provider/domain and backup policy will
    be used?

When a decision blocks implementation, ask only the most relevant
question instead of making an assumption.

------------------------------------------------------------------------

# 17. First Instruction to the AI Agent

After placing this file in the project repository, give the coding agent
the following instruction:

> Read `PROJECT_CONTEXT.md` completely before doing anything. Do not
> start implementing features yet. First inspect the repository (if it
> already exists), then produce:
>
> 1.  A concise understanding of the product and its user roles.
> 2.  A list of backend modules and their responsibilities.
> 3.  A proposed PostgreSQL/Prisma ERD with relationships, constraints,
>     and indexes.
> 4.  A role-permission matrix with department and event scope.
> 5.  A proposed backend folder structure.
> 6.  A prioritized 10-day backend implementation plan.
> 7.  A list of unresolved product decisions that block implementation.
>
> Identify conflicts, risks, and assumptions. Do not invent missing
> requirements. Do not modify code or database schema until the product
> owner reviews and approves the plan.

------------------------------------------------------------------------

**End of master project context.**
