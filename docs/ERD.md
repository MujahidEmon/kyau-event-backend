# Entity–Relationship Design (ERD)

**Document role:** Proposed PostgreSQL data model for the MVP. **`PROJECT_CONTEXT.md` is the top-level source of truth.**
**Status:** **Proposal for approval.** No Prisma schema written, no migrations created, no database touched. Per Prompt 03, wait for review before implementing.
**Date:** 2026-11-30

**Labels:** `[CONFIRMED]` = requirement from `PROJECT_CONTEXT.md` · `[PROPOSED]` = design choice needing approval · `[OPEN]` = depends on an unresolved decision (see [DECISIONS.md](DECISIONS.md)).

**Conventions used below (proposed):**
- Primary keys are `uuid` (default `gen_random_uuid()`), except pure join tables which use composite PKs.
- All timestamps are `timestamptz`, stored/compared in UTC.
- Money is `numeric(12,2)` + `currency char(3)` (BDT for MVP).
- Every table has `created_at timestamptz not null default now()`; mutable tables add `updated_at`.
- Status columns are PostgreSQL enums (one enum per concept). Enumerated values below.
- Soft-delete is intentionally avoided for audit-relevant rows; instead use status transitions + append-only history.

---

## 1. Mermaid ERD (MVP core)

> Readable at a high level. Attributes shown are a representative subset; the authoritative definition is the data dictionary in §2.

```mermaid
erDiagram
    DEPARTMENTS ||--o{ USERS : "has"
    USERS ||--o{ USER_ROLES : "assigned"
    ROLES ||--o{ USER_ROLES : "grants"
    ROLES ||--o{ ROLE_PERMISSIONS : "has"
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "in"

    USERS ||--o{ REFRESH_TOKENS : "owns"
    USERS ||--o{ PASSWORD_RESET_TOKENS : "owns"

    DEPARTMENTS ||--o{ EVENTS : "owns"
    EVENT_CATEGORIES ||--o{ EVENTS : "classifies"
    USERS ||--o{ EVENTS : "creates"
    EVENTS ||--o{ EVENT_STATUS_HISTORY : "logs"
    EVENTS ||--o{ EVENT_ASSIGNMENTS : "assigns"
    USERS ||--o{ EVENT_ASSIGNMENTS : "assigned_to"
    EVENTS ||--o{ EVENT_SESSIONS : "has"
    EVENTS ||--o{ EVENT_SPEAKERS : "features"
    SPEAKERS ||--o{ EVENT_SPEAKERS : "at"

    EVENTS ||--o{ REGISTRATION_FORM_FIELDS : "defines"
    EVENTS ||--o{ REGISTRATIONS : "receives"
    USERS ||--o{ REGISTRATIONS : "makes"
    REGISTRATIONS ||--o{ REGISTRATION_ANSWERS : "answers"
    REGISTRATION_FORM_FIELDS ||--o{ REGISTRATION_ANSWERS : "prompts"
    REGISTRATIONS ||--o{ REGISTRATION_DOCUMENTS : "attaches"
    REGISTRATIONS ||--o{ REGISTRATION_STATUS_HISTORY : "logs"

    EVENTS ||--o| EVENT_PAYMENT_CONFIGS : "configures"
    EVENT_PAYMENT_CONFIGS ||--o{ PAYMENT_METHOD_ACCOUNTS : "lists"
    REGISTRATIONS ||--o{ PAYMENT_SUBMISSIONS : "submits"
    PAYMENT_SUBMISSIONS ||--o{ PAYMENT_REVIEWS : "reviewed_by"
    REGISTRATIONS ||--o{ REFUNDS : "refunded"

    REGISTRATIONS ||--o| TICKETS : "issued"
    EVENTS ||--o{ TICKETS : "scopes"
    REGISTRATIONS ||--o| ATTENDANCE_RECORDS : "attends"
    ATTENDANCE_RECORDS ||--o{ ATTENDANCE_CORRECTIONS : "corrected"

    MEDIA_ASSETS ||--o{ EVENTS : "cover"
    MEDIA_ASSETS ||--o{ PAYMENT_SUBMISSIONS : "proof"
    MEDIA_ASSETS ||--o{ REGISTRATION_DOCUMENTS : "file"

    EVENTS ||--o{ COMMITTEES : "has"
    COMMITTEES ||--o{ COMMITTEE_MEMBERS : "includes"
    USERS ||--o{ COMMITTEE_MEMBERS : "serves"
    COMMITTEES ||--o{ COMMITTEE_TASKS : "owns"
    USERS ||--o{ COMMITTEE_TASKS : "assigned"

    EVENTS ||--o| TOUR_DETAILS : "extends"
    TOUR_DETAILS ||--o{ TOUR_ITINERARY_ITEMS : "schedules"
    TOUR_DETAILS ||--o{ TOUR_GROUPS : "groups"

    USERS ||--o{ NOTIFICATIONS : "receives"
    EVENTS ||--o{ ANNOUNCEMENTS : "publishes"

    USERS ||--o{ AUDIT_LOGS : "acts"
```

**Post-MVP entities** (`certificates`, `feedback`) are intentionally omitted from the diagram; see §10.

---

## 2. Data Dictionary

### 2.1 Identity, roles, departments, assignments

#### `departments` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| name | text | not null, unique | Official names `[D-4 resolved 2026-12-14]` |
| code | text | not null, unique | Short identifier `[D-4 resolved 2026-12-14]` |
| status | department_status | not null default `ACTIVE` | `ACTIVE`/`INACTIVE` |
| created_at, updated_at | timestamptz | not null | |

#### `users` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| full_name | text | not null | Student Name |
| email | citext | not null, unique | Email (updateable via PATCH /users/me); login identifier candidate `[OPEN D-2]` |
| student_id | text | unique, nullable | Student Id; authoritative identity candidate `[OPEN D-2]` |
| contact_no | text | nullable | Contact no (updateable via PATCH /users/me); Prisma field `phone` |
| password_hash | text | not null | bcrypt/argon2; **never returned** |
| department_id | uuid | FK → departments, nullable | Student Department |
| status | user_status | not null default `PENDING` | `PENDING`/`ACTIVE`/`INACTIVE` |
| token_version | integer | not null default 0 | Bumped to revoke all access tokens |
| last_login_at | timestamptz | nullable | |
| created_at, updated_at | timestamptz | not null | |

Indexes: `email` unique, `student_id` unique (partial `where student_id is not null`), `(department_id)`, `(status)`.
`[OPEN D-1]` self-registration vs admin-provisioned affects initial `status` (self-register → `PENDING`; admin-created → `ACTIVE`).

#### `roles` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| name | text | not null, unique | `SUPER_ADMIN`, `DEPT_ADMIN`, `ORGANIZER`, `STUDENT`, `COMMITTEE_MEMBER`, `VOLUNTEER`, `GUEST` |
| description | text | nullable | |
| scope_type | role_scope | not null | `GLOBAL`/`DEPARTMENT`/`EVENT`/`SELF` |
| is_system | boolean | not null default true | System roles not deletable |

#### `permissions` `[PROPOSED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| resource | text | not null | e.g. `event`, `payment` |
| action | text | not null | e.g. `publish`, `verify` |
| key | text | not null, unique | `resource:action` |

Unique: `(resource, action)`.

#### `role_permissions` `[PROPOSED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| role_id | uuid | FK → roles | |
| permission_id | uuid | FK → permissions | |
| PK | | composite `(role_id, permission_id)` | |

#### `user_roles` `[PROPOSED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| user_id | uuid | FK → users | |
| role_id | uuid | FK → roles | |
| department_id | uuid | FK → departments, nullable | Null = global grant |
| assigned_by | uuid | FK → users, nullable | |
| created_at | timestamptz | not null | |
| PK | | composite `(user_id, role_id, department_id)` | |

Rationale: a user may be a Student *and* a committee member of a specific event; `department_id` scopes department-limited roles. Event-scoped rights come from `event_assignments`, not here `[PROPOSED P-2]`.
`[OPEN D-H]` whether Dept Admin can grant roles.

#### `refresh_tokens` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| user_id | uuid | FK → users | |
| token_hash | text | not null, unique | Hash only, never raw |
| family_id | uuid | not null | Rotation family for reuse detection |
| expires_at | timestamptz | not null | |
| revoked_at | timestamptz | nullable | |
| replaced_by_id | uuid | FK → refresh_tokens, nullable | Rotation chain |
| created_at | timestamptz | not null | |

Index: `(user_id, family_id)`.

#### `password_reset_tokens` `[CONFIRMED, if email available D-3]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| user_id | uuid | FK → users | |
| token_hash | text | not null, unique | |
| expires_at | timestamptz | not null | |
| used_at | timestamptz | nullable | |
| created_at | timestamptz | not null | |

#### `event_assignments` `[CONFIRMED — §4/§5.6 event-scope rights]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| user_id | uuid | FK → users | |
| assignment_type | assignment_type | not null | `ORGANIZER`/`PAYMENT_VERIFIER`/`COMMITTEE_LEAD`/`COMMITTEE_MEMBER`/`VOLUNTEER`/`SCANNER` |
| permissions_override | jsonb | nullable | Optional extra permission keys; default from role |
| assigned_by | uuid | FK → users, nullable | |
| created_at | timestamptz | not null | |

Unique: `(event_id, user_id, assignment_type)`. Indexes: `(user_id)`, `(event_id)`.
This is how "organizer assigned to Event X but not Y" and "assigned payment verifiers" are represented `[CONFIRMED]`.

### 2.2 Events

#### `event_categories` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| name | text | not null, unique | Exactly the six approved |
| slug | text | not null, unique | |
| is_active | boolean | not null default true | |
| display_order | int | not null default 0 | |

Seeded with: Seminar, Workshop, Conference, Training Session, Department Tour, Cultural Program. Banned categories must never be seeded.

#### `events` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| title | text | not null | |
| slug | text | not null, unique | |
| description | text | not null | |
| category_id | uuid | FK → event_categories | |
| department_id | uuid | FK → departments | Owning department |
| created_by | uuid | FK → users | |
| status | event_status | not null default `DRAFT` | See §3 |
| visibility | event_visibility | not null default `PRIVATE` | `PUBLIC`/`PRIVATE` |
| audience | event_audience | not null default `UNIVERSITY` | `UNIVERSITY`/`DEPARTMENT`/`DEPARTMENT_AND_GUESTS` `[OPEN D-11]` |
| venue | text | nullable | |
| timezone | text | not null default 'Asia/Dhaka' | For display |
| start_at | timestamptz | not null | |
| end_at | timestamptz | not null | |
| registration_open_at | timestamptz | not null | |
| registration_close_at | timestamptz | not null | |
| capacity | int | not null, `check (capacity >= 0)` | 0 = unlimited? `[OPEN]` — use null for unlimited if needed |
| registered_count | int | not null default 0, `check (registered_count >= 0)` | Atomic counter for capacity |
| requires_approval | boolean | not null | Event's registration review policy `[OPEN D-6]` |
| cover_media_id | uuid | FK → media_assets, nullable | |
| contact_email | citext | nullable | |
| contact_phone | text | nullable | |
| approved_by | uuid | FK → users, nullable | |
| approved_at | timestamptz | nullable | |
| published_at | timestamptz | nullable | |
| created_at, updated_at | timestamptz | not null | |

Checks: `end_at > start_at`; `registration_close_at <= start_at`; `registration_open_at < registration_close_at` `[CONFIRMED §5.4]`.
Indexes: `(status, department_id)`, `(category_id)`, `(start_at)`, `(visibility, status)` for discovery.

#### `event_status_history` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| from_status | event_status | nullable | Null on creation |
| to_status | event_status | not null | |
| actor_id | uuid | FK → users | |
| reason | text | nullable | Required for reject/cancel |
| created_at | timestamptz | not null | |

Append-only. Index `(event_id, created_at)`.

#### `event_sessions` `[CONFIRMED, PROPOSED as sub-resource]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| title | text | not null | |
| description | text | nullable | |
| start_at | timestamptz | not null | |
| end_at | timestamptz | not null | `check (end_at > start_at)` |
| venue | text | nullable | |
| order_index | int | not null default 0 | |
| created_at | timestamptz | not null | |

Index `(event_id, order_index)`.

#### `speakers` `[CONFIRMED, PROPOSED as sub-resource]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| name | text | not null | |
| designation | text | nullable | |
| organization | text | nullable | |
| bio | text | nullable | |
| photo_media_id | uuid | FK → media_assets, nullable | |
| created_at | timestamptz | not null | |

#### `event_speakers` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| event_id | uuid | FK → events | |
| speaker_id | uuid | FK → speakers | |
| session_id | uuid | FK → event_sessions, nullable | Optional session tie |
| PK | | composite `(event_id, speaker_id, session_id)` | |

### 2.3 Registration

Registration status and payment status are **separate columns** `[CONFIRMED]`. `payment_status` on the registration is the current aggregate; detailed submissions/decisions live in the payments module.

#### `registration_form_fields` `[CONFIRMED — custom form fields]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| label | text | not null | |
| field_type | field_type | not null | `TEXT`/`TEXTAREA`/`NUMBER`/`DATE`/`SELECT`/`MULTISELECT`/`CHECKBOX`/`FILE` |
| is_required | boolean | not null default false | |
| options | jsonb | nullable | For SELECT types |
| order_index | int | not null default 0 | |
| created_at | timestamptz | not null | |

Index `(event_id, order_index)`.

#### `registrations` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| user_id | uuid | FK → users | Derived from token, never client-supplied |
| status | registration_status | not null default `PENDING` | See §4 |
| payment_status | payment_status | not null default `UNPAID` | Separate concept; `WAIVED` for free |
| registered_at | timestamptz | not null | |
| confirmed_at | timestamptz | nullable | Set when all conditions met |
| cancelled_at | timestamptz | nullable | |
| created_at, updated_at | timestamptz | not null | |

**Constraints (critical):**
- Partial unique index to prevent duplicate active registration (§11):
  ```sql
  CREATE UNIQUE INDEX registrations_active_unique
    ON registrations (event_id, user_id)
    WHERE status NOT IN ('CANCELLED', 'WITHDRAWN', 'REJECTED');
  ```
- Indexes: `(event_id, status)`, `(user_id)`, `(payment_status)`.

#### `registration_answers` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations | |
| form_field_id | uuid | FK → registration_form_fields | |
| value | text | nullable | Scalar answer; multi-values stored as jsonb in `value_json` if needed |
| value_json | jsonb | nullable | For MULTISELECT |

Unique `(registration_id, form_field_id)`.

#### `registration_documents` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations | |
| media_id | uuid | FK → media_assets | Private file |
| document_type | text | nullable | e.g. `CONSENT`, `ID`, `OTHER` |
| created_at | timestamptz | not null | |

#### `registration_status_history` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations | |
| from_status | registration_status | nullable | |
| to_status | registration_status | not null | |
| actor_id | uuid | FK → users, nullable | Null = system (auto) |
| reason | text | nullable | |
| created_at | timestamptz | not null | |

Index `(registration_id, created_at)`.

### 2.4 Payments

#### `event_payment_configs` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events, **unique** | One config per event |
| is_paid | boolean | not null | False = free |
| fee_amount | numeric(12,2) | not null default 0, `check (fee_amount >= 0)` | BDT |
| currency | char(3) | not null default 'BDT' | |
| payment_deadline | timestamptz | nullable | |
| proof_required | boolean | not null default true | `[OPEN D-D]` per-event configurable |
| instructions | text | nullable | |
| created_at, updated_at | timestamptz | not null | |

#### `payment_method_accounts` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| config_id | uuid | FK → event_payment_configs | |
| method | payment_method | not null | `BKASH`/`NAGAD`/`ROCKET`/`OTHER_MFS`/`BANK` |
| receiver_account | text | not null | |
| account_type | text | nullable | personal/merchant if relevant |
| is_enabled | boolean | not null default true | |
| instructions | text | nullable | |

Unique `(config_id, method)`.

#### `payment_submissions` `[CONFIRMED — append-only]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations | |
| method | payment_method | not null | |
| amount | numeric(12,2) | not null, `check (amount > 0)` | |
| sender_account | text | nullable | |
| receiver_account | text | nullable | |
| reference_raw | text | not null | As typed |
| reference_normalized | text | not null | trim/uppercase/strip for dedup |
| paid_at | timestamptz | nullable | |
| proof_media_id | uuid | FK → media_assets, nullable | Private |
| note | text | nullable | |
| status | payment_status | not null default `SUBMITTED` | Submission-level status |
| submitted_at | timestamptz | not null | |
| reviewed_at | timestamptz | nullable | |

**Constraints:**
- Provider-aware dedup — proposed unique index `[OPEN D-A]`:
  ```sql
  CREATE UNIQUE INDEX payment_reference_unique
    ON payment_submissions (method, reference_normalized)
    WHERE status NOT IN ('REJECTED');  -- adjust scope per D-A
  ```
  If dedup must be per-event or per-participant, add `event_id`/`user_id` to the key instead.
- Indexes: `(registration_id)`, `(status)`, `(reference_normalized)`.

**Never updated in place after review** except `status`/`reviewed_at` for the current row; history is preserved via `payment_reviews`.

#### `payment_reviews` `[CONFIRMED — append-only]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| submission_id | uuid | FK → payment_submissions | |
| reviewer_id | uuid | FK → users | Must be assigned verifier |
| decision | review_decision | not null | `VERIFY`/`REJECT`/`REQUEST_RESUBMISSION` |
| reason | text | nullable | Required for reject/resubmission |
| note | text | nullable | Internal note |
| created_at | timestamptz | not null | |

Index `(submission_id, created_at)`.

#### `refunds` `[CONFIRMED — record only]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations | |
| submission_id | uuid | FK → payment_submissions, nullable | |
| amount | numeric(12,2) | not null, `check (amount > 0)` | |
| reason | text | nullable | |
| status | refund_status | not null default `RECORDED` | `RECORDED`/`PROCESSED` `[OPEN D-10]` |
| recorded_by | uuid | FK → users | |
| created_at | timestamptz | not null | |

Actual money movement happens outside the platform `[CONFIRMED]`.

### 2.5 Tickets & attendance

#### `tickets` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations, **unique** | One active ticket per registration |
| event_id | uuid | FK → events | Denormalized for event-scoped checks |
| token_hash | text | not null, **unique** | sha256 of 256-bit raw token; raw never stored |
| status | ticket_status | not null default `ACTIVE` | `ACTIVE`/`REVOKED`/`USED` |
| issued_at | timestamptz | not null | |
| used_at | timestamptz | nullable | Set atomically on check-in |
| used_by | uuid | FK → users, nullable | Staff who checked in |
| revoked_at | timestamptz | nullable | |
| reissued_from_id | uuid | FK → tickets, nullable | Reissue chain |

Indexes: `(event_id)`, `(status)`.
`registration_id` unique prevents multiple live tickets; reissue revokes old and creates new.

#### `attendance_records` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| registration_id | uuid | FK → registrations, **unique** | Second backstop vs double attendance |
| event_id | uuid | FK → events | |
| method | attendance_method | not null | `QR`/`MANUAL` |
| checked_in_by | uuid | FK → users | |
| checked_in_at | timestamptz | not null | |
| created_at | timestamptz | not null | |

Index `(event_id)`.

#### `attendance_corrections` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| attendance_id | uuid | FK → attendance_records | |
| correction_type | text | not null | e.g. `UNDO`, `REINSTATE`, `EDIT` |
| reason | text | not null | |
| actor_id | uuid | FK → users | |
| created_at | timestamptz | not null | |

Append-only; never silently overwrite attendance.

### 2.6 Media

#### `media_assets` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| owner_user_id | uuid | FK → users | |
| purpose | media_purpose | not null | `EVENT_COVER`/`PAYMENT_PROOF`/`REGISTRATION_DOCUMENT`/`SPEAKER_PHOTO`/`OTHER` |
| cloudinary_public_id | text | not null | Server-controlled |
| resource_type | text | not null | image/pdf/etc |
| format | text | nullable | |
| bytes | int | not null, `check (bytes > 0)` | |
| is_private | boolean | not null default true | Proofs/docs are private |
| created_at | timestamptz | not null | |

Index `(owner_user_id, purpose)`.

### 2.7 Committees

#### `committees` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| type | committee_type | not null | Organizing, Registration, Transport, Finance, Hospitality, Discipline, Media, Decoration, Technical, Reception, Cultural, Volunteer |
| name | text | nullable | Optional custom name |
| description | text | nullable | |
| created_at | timestamptz | not null | |

Index `(event_id)`.

#### `committee_members` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| committee_id | uuid | FK → committees | |
| user_id | uuid | FK → users | |
| role_in_committee | text | not null default 'MEMBER' | `LEAD`/`MEMBER` |
| created_at | timestamptz | not null | |

Unique `(committee_id, user_id)`.

#### `committee_tasks` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| committee_id | uuid | FK → committees | |
| title | text | not null | |
| description | text | nullable | |
| assignee_id | uuid | FK → users, nullable | |
| due_at | timestamptz | nullable | |
| status | task_status | not null default `TODO` | `TODO`/`IN_PROGRESS`/`BLOCKED`/`DONE` |
| notes | text | nullable | |
| created_at, updated_at | timestamptz | not null | |

Index `(committee_id, status)`, `(assignee_id)`.

### 2.8 Tours (foundation)

#### `tour_details` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events, **unique** | Extends an event |
| destination | text | not null | |
| description | text | nullable | |
| consent_required | boolean | not null default false | |
| supervisor_name | text | nullable | |
| supervisor_contact | text | nullable | Access-controlled |
| created_at | timestamptz | not null | |

#### `tour_itinerary_items` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| tour_id | uuid | FK → tour_details | |
| order_index | int | not null default 0 | |
| start_at | timestamptz | nullable | |
| activity | text | not null | |
| location | text | nullable | |

#### `tour_groups` `[CONFIRMED — foundation]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| tour_id | uuid | FK → tour_details | |
| name | text | not null | |
| capacity | int | nullable | |
| vehicle_info | text | nullable | Bus/vehicle |
| created_at | timestamptz | not null | |

Seat allocation / group membership intentionally deferred to post-MVP `[CONFIRMED §11.2]`.

### 2.9 Notifications

#### `notifications` `[CONFIRMED — in-app MVP]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| user_id | uuid | FK → users | Recipient |
| type | text | not null | e.g. `REGISTRATION_STATUS`, `PAYMENT_STATUS`, `EVENT_REMINDER` |
| title | text | not null | |
| body | text | not null | |
| data | jsonb | nullable | Deep-link payload |
| read_at | timestamptz | nullable | |
| created_at | timestamptz | not null | |

Index `(user_id, read_at)`.

#### `push_tokens` `[CONFIRMED — Expo push]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| user_id | uuid | FK → users, cascade delete | Device owner |
| token | text | unique, not null | `ExponentPushToken[...]` |
| platform | enum `PushPlatform` | `ANDROID` \| `IOS` | |
| device_id | text | nullable | Optional device identifier |
| app_version | text | nullable | Optional app version |
| last_seen_at | timestamptz | not null | Updated on each registration |
| created_at | timestamptz | not null | |
| updated_at | timestamptz | not null | |

Index `(user_id)`; unique `(token)`. Tokens are reassigned if a device changes account.

#### `announcements` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| event_id | uuid | FK → events | |
| title | text | not null | |
| body | text | not null | |
| created_by | uuid | FK → users | |
| created_at | timestamptz | not null | |

Index `(event_id, created_at)`.

### 2.10 Audit

#### `audit_logs` `[CONFIRMED]`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| actor_id | uuid | FK → users, nullable | Null for system actions |
| action | text | not null | e.g. `payment.verify` |
| target_type | text | not null | entity name |
| target_id | uuid | nullable | |
| before_summary | jsonb | nullable | Safe diff only; no secrets |
| after_summary | jsonb | nullable | Safe diff only |
| outcome | text | not null | `SUCCESS`/`FAILURE` |
| ip | inet | nullable | |
| created_at | timestamptz | not null | |

Append-only. Indexes `(target_type, target_id)`, `(actor_id, created_at)`, `(action)`.
Never store passwords, tokens, or full documents `[CONFIRMED]`.

---

## 3. Event Lifecycle & Approval History

Persisted statuses `[PROPOSED P-3]`: `DRAFT`, `SUBMITTED`, `APPROVED`, `REJECTED`, `PUBLISHED`, `CANCELLED`, `COMPLETED`, `ARCHIVED`. Temporal states (`REGISTRATION_OPEN`, `ONGOING`) are **derived**, not persisted.

Approval is modeled two ways:
1. `events.status` + `events.approved_by/approved_at` for the current state.
2. `event_status_history` as the **append-only audit of every transition** (from → to, actor, reason, time).

Reject → edit → resubmit is represented by `REJECTED → DRAFT → SUBMITTED` rows, preserving the full attempt history. This satisfies "preserve approval/status history" without a separate approval-requests table.

---

## 4. Registration vs Payment State Machines (data view)

**Registration** `registration_status`: `PENDING`, `APPROVED`, `CONFIRMED`, `REJECTED`, `WAITLISTED`, `CANCELLED`, `WITHDRAWN`.
Transitions recorded in `registration_status_history`. Only `CONFIRMED` permits ticket issuance.

**Payment** `payment_status` (on registration and submission): `UNPAID`, `WAIVED`, `SUBMITTED`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED`, `REFUNDED`.

The two are linked only by a confirmation rule evaluated in one place: registration becomes `CONFIRMED` iff `status == APPROVED` (or auto-approved) **and** (`payment_status == VERIFIED` or `WAIVED`). A ticket is issued in the same transaction. **Neither status implies the other.** `[CONFIRMED C-7]`

---

## 5. Relationships Summary (FK cardinality)

| Relationship | Cardinality | FK |
|---|---|---|
| department → users | 1:N | users.department_id |
| user ↔ role | M:N via user_roles | user_roles |
| role ↔ permission | M:N via role_permissions | role_permissions |
| department → events | 1:N | events.department_id |
| category → events | 1:N | events.category_id |
| user → events (creator) | 1:N | events.created_by |
| event → status history | 1:N | event_status_history.event_id |
| event ↔ user (assignment) | M:N | event_assignments |
| event → sessions | 1:N | event_sessions.event_id |
| event ↔ speakers (session-aware) | M:N | event_speakers |
| event → form fields | 1:N | registration_form_fields.event_id |
| event → registrations | 1:N | registrations.event_id |
| user → registrations | 1:N | registrations.user_id |
| registration → answers | 1:N | registration_answers.registration_id |
| registration → documents | 1:N | registration_documents.registration_id |
| registration → status history | 1:N | registration_status_history.registration_id |
| event → payment config | 1:1 | event_payment_configs.event_id (unique) |
| config → method accounts | 1:N | payment_method_accounts.config_id |
| registration → submissions | 1:N | payment_submissions.registration_id |
| submission → reviews | 1:N | payment_reviews.submission_id |
| registration → refunds | 1:N | refunds.registration_id |
| registration → ticket | 1:1 | tickets.registration_id (unique) |
| registration → attendance | 1:1 | attendance_records.registration_id (unique) |
| attendance → corrections | 1:N | attendance_corrections.attendance_id |
| event → committees | 1:N | committees.event_id |
| committee ↔ user | M:N via committee_members | committee_members |
| committee → tasks | 1:N | committee_tasks.committee_id |
| event → tour details | 1:1 | tour_details.event_id (unique) |
| tour → itinerary items | 1:N | tour_itinerary_items.tour_id |
| tour → groups | 1:N | tour_groups.tour_id |
| user → notifications | 1:N | notifications.user_id |
| event → announcements | 1:N | announcements.event_id |

---

## 6. Enum Definitions (proposed values)

| Enum | Values |
|---|---|
| user_status | PENDING, ACTIVE, INACTIVE |
| department_status | ACTIVE, INACTIVE |
| role_scope | GLOBAL, DEPARTMENT, EVENT, SELF |
| assignment_type | ORGANIZER, PAYMENT_VERIFIER, COMMITTEE_LEAD, COMMITTEE_MEMBER, VOLUNTEER, SCANNER |
| event_status | DRAFT, SUBMITTED, APPROVED, REJECTED, PUBLISHED, CANCELLED, COMPLETED, ARCHIVED |
| event_visibility | PUBLIC, PRIVATE |
| event_audience | UNIVERSITY, DEPARTMENT, DEPARTMENT_AND_GUESTS |
| field_type | TEXT, TEXTAREA, NUMBER, DATE, SELECT, MULTISELECT, CHECKBOX, FILE |
| registration_status | PENDING, APPROVED, CONFIRMED, REJECTED, WAITLISTED, CANCELLED, WITHDRAWN |
| payment_status | UNPAID, WAIVED, SUBMITTED, UNDER_REVIEW, VERIFIED, REJECTED, RESUBMISSION_REQUIRED, REFUNDED |
| payment_method | BKASH, NAGAD, ROCKET, OTHER_MFS, BANK |
| review_decision | VERIFY, REJECT, REQUEST_RESUBMISSION |
| refund_status | RECORDED, PROCESSED |
| ticket_status | ACTIVE, REVOKED, USED |
| attendance_method | QR, MANUAL |
| committee_type | ORGANIZING, REGISTRATION, TRANSPORT, FINANCE, HOSPITALITY, DISCIPLINE, MEDIA, DECORATION, TECHNICAL, RECEPTION, CULTURAL, VOLUNTEER |
| task_status | TODO, IN_PROGRESS, BLOCKED, DONE |
| media_purpose | EVENT_COVER, PAYMENT_PROOF, REGISTRATION_DOCUMENT, SPEAKER_PHOTO, OTHER |

---

## 7. Index & Constraint Register (highlights)

| Table | Type | Definition | Purpose |
|---|---|---|---|
| users | unique | email | login identity |
| users | unique partial | student_id `where not null` | identity `[OPEN D-2]` |
| registrations | unique partial | (event_id, user_id) where status ∉ {CANCELLED, WITHDRAWN, REJECTED} | prevent duplicate active registration |
| registrations | check | — | (none) |
| events | check | end_at > start_at; registration_close_at <= start_at | valid windows |
| events | check | capacity >= 0; registered_count >= 0 | counter sanity |
| payment_submissions | unique partial | (method, reference_normalized) where status ≠ REJECTED | duplicate payment ref `[OPEN D-A]` |
| tickets | unique | token_hash | opaque token lookup |
| tickets | unique | registration_id | one live ticket |
| attendance_records | unique | registration_id | no double attendance |
| event_payment_configs | unique | event_id | one config per event |
| payment_method_accounts | unique | (config_id, method) | one receiver per method |
| committee_members | unique | (committee_id, user_id) | no duplicate membership |
| tour_details | unique | event_id | one tour per event |

**Partial unique indexes require hand-written migration SQL** — Prisma's schema DSL cannot express them (see §11, P-5).

---

## 8. Concurrency & Integrity Risks

| # | Risk | Design response |
|---|---|---|
| 1 | **Overbooking** — concurrent registrations exceed capacity | `SELECT ... FOR UPDATE` on event row + atomic `UPDATE events SET registered_count = registered_count + 1 WHERE id=$1 AND registered_count < capacity RETURNING`; `check (registered_count >= 0)`. |
| 2 | **Duplicate registration** — same user twice concurrently | Partial unique index on active registrations; catch unique violation → friendly conflict. |
| 3 | **Duplicate payment reference** — same TrxID reused | Normalize + partial unique index; catch violation; cross-method fuzzy check in service `[OPEN D-A]`. |
| 4 | **Duplicate attendance** — concurrent scans | Atomic `UPDATE tickets SET used_at=now(), used_by=$s WHERE token_hash=$h AND used_at IS NULL AND event_id=$e RETURNING`; unique `attendance_records.registration_id`. |
| 5 | **Ticket reissue race** | `registration_id` unique on tickets + revoke-then-create inside one transaction. |
| 6 | **Status history loss / overwrite** | Append-only `*_status_history`, `payment_reviews`, `attendance_corrections`; no UPDATE on prior rows. |
| 7 | **Payment confirmed without registration approval (or vice versa)** | Single confirmation predicate in service, evaluated inside the payment-review transaction; regression tests for both partial cases. |
| 8 | **Private proof exposure** | `media_assets.is_private=true` for proofs/docs; signed short-lived access only; no proof URL in public event payloads. |
| 9 | **Refresh-token replay** | `token_hash` only + `family_id` rotation + revoke-on-reuse. |
| 10 | **Role escalation** | `user_roles`/`event_assignments` written only via authorized endpoints; audit each change. |
| 11 | **Free-event bypass of capacity/approval** | `is_paid=false` only sets `payment_status=WAIVED`; capacity and approval rules still apply. |
| 12 | **Timezone window bugs** | All `timestamptz`, UTC comparisons; display in `events.timezone`. |
| 13 | **Orphaned media** | FK + purpose check; deletion rules deferred `[OPEN D-14]`. |
| 14 | **Department reassignment changing access mid-session** | Read department from DB on each authz check, not the token. |

---

## 9. Assumptions

- `[A1]` One PostgreSQL database; `uuid` PKs; `citext` for email.
- `[A2]` A user may hold multiple roles (e.g. Student + event committee member); event-level rights come from `event_assignments`.
- `[A3]` Payment status is a single current field on the registration plus append-only submissions/reviews — not a separate 1:1 table (avoids over-engineering).
- `[A4]` One active ticket per registration; reissue revokes and replaces.
- `[A5]` `capacity = 0` or `null` semantics for "unlimited" to be decided `[OPEN]` — default assumption: `capacity` is a positive integer, no unlimited events in MVP.
- `[A6]` Tours extend `events` 1:1 rather than duplicating registration/payment.
- `[A7]` Notifications are in-app only for MVP; no delivery table/queue.

---

## 10. MVP vs Post-MVP Entities

### MVP (this document)
`departments`, `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `refresh_tokens`, `password_reset_tokens`, `event_assignments`, `event_categories`, `events`, `event_status_history`, `event_sessions`, `speakers`, `event_speakers`, `registration_form_fields`, `registrations`, `registration_answers`, `registration_documents`, `registration_status_history`, `event_payment_configs`, `payment_method_accounts`, `payment_submissions`, `payment_reviews`, `refunds`, `tickets`, `attendance_records`, `attendance_corrections`, `media_assets`, `committees`, `committee_members`, `committee_tasks`, `tour_details`, `tour_itinerary_items`, `tour_groups`, `notifications`, `announcements`, `audit_logs`.

### Post-MVP (not modeled yet)
| Entity | Purpose |
|---|---|
| `certificate_templates` | Reusable certificate layouts `[CONFIRMED §5.14]` |
| `certificates` | Issued certificate, unique ID, holder, event, status (issued/revoked/reissued), verification token |
| `certificate_verifications` | Public verification lookups (minimal disclosure) |
| `feedback_forms` | Per-event feedback config |
| `feedback_questions` | Question + type + order |
| `feedback_responses` | Responses (optionally anonymous) |
| `tour_group_members` | Seat/group allocation (advanced logistics) |

Only add post-MVP entities when their feature is approved `[CONFIRMED §11.2]`.

---

## 11. Notes for Prisma Implementation (Prompt 07 — implemented)

- Prisma can express enums, FKs, composite uniques, and most indexes.
- **Cannot express partial unique indexes** → added in `prisma/sql/init_constraints.sql`, appended to the initial migration.
- `citext` and `gen_random_uuid()` require `CREATE EXTENSION` (`citext`, `pgcrypto`) — done in the same SQL file.
- All timestamps use `@db.Timestamptz`; money uses `@db.Decimal(12,2)`.
- CHECK constraints are raw SQL (`prisma/sql/init_constraints.sql`), because the schema DSL cannot express them.

---

## 12. Business Decisions Requiring Approval (schema-blocking)

These must be resolved before the schema is implemented. Cross-referenced to [DECISIONS.md](DECISIONS.md).

| Ref | Decision | Schema impact |
|---|---|---|
| D-1 | Account provisioning | `users.status` default; whether self-registration endpoint exists |
| D-2 | Authoritative identity (email / student_id / both) | unique constraints on `users` |
| D-4 | Official departments | **Resolved 2026-12-14** — ten departments seeded (`ENG`, `CSE`, `BBA`, `PHR`, `BBT`, `MIC`, `EEE`, `LAW`, `MTE`, `ICT`). |
| D-5 | Event approver role; mandatory? | **Resolved 2026-12-14** — two-stage HOD → Super Admin approval; see `STATE-TRANSITIONS.md` §1. |
| D-6 | Auto vs reviewed registration | `events.requires_approval` semantics; `registrations.status` flow |
| D-8 | Per-event payment methods/receivers | `event_payment_configs` / `payment_method_accounts` (assumed per-event) |
| D-9 / D-F | Payment verifier assignment; dept-admin inherent? | `event_assignments` usage; authz only (no schema change) |
| D-A | Payment-reference dedup scope | unique index columns on `payment_submissions` |
| D-B | Waiting list; capacity accounting | `registrations.status` WAITLISTED; `events.registered_count` semantics |
| D-C | Amount tolerance | `payment_submissions.amount` validation rule |
| D-D | Proof always required vs configurable | `event_payment_configs.proof_required` default |
| D-E | Sessions/speakers as sub-resources | entity ownership (assumed sub-resources) |
| D-10 | Refund fields/statuses | `refunds.status` values |
| D-12 | Attendance granularity | whether `attendance_records` needs `session_id` post-MVP |

**Awaiting review.** No Prisma schema, migration, or database command will be run until this ERD and the decisions above are approved.

---

## 13. Implementation Clarifications (Prompt 07)

The schema in `prisma/schema.prisma` implements this ERD. Where Prisma/PostgreSQL forced or a choice was made, it is recorded here. **No business rule was changed.**

### 13.1 Table/enum parity
- All **38 MVP tables** in §2 are implemented as Prisma models; `certificates`, `feedback_*`, and `push_tokens` are also implemented (see §14 and the `20261220120000_push_tokens` migration). Only `tour_group_members` remains post-MVP/not modelled.
- All **18 enums** in §6 are implemented with the exact values listed; `PushPlatform` was added for mobile push tokens.

### 13.2 Deviations from the ERD (structural)

| # | ERD said | Implemented | Reason |
|---|---|---|---|
| 1 | `user_roles` PK = `(user_id, role_id, department_id)` | Surrogate `id` PK + `UNIQUE(user_id, role_id, department_id)` | `department_id` is nullable (null = global grant); PostgreSQL PK columns must be NOT NULL. A partial unique index (`user_roles_global_unique … WHERE department_id IS NULL`) enforces one global grant. |
| 2 | `event_speakers` PK = `(event_id, speaker_id, session_id)` | Surrogate `id` PK + `UNIQUE(event_id, speaker_id)`; `session_id` kept as nullable FK | Same NOT NULL constraint: `session_id` is optional. |
| 3 | "JSONB for `registration_answers.value_json` if needed" | Implemented as `Json? @db.JsonB` | It is needed for MULTISELECT. |
| 4 | `event_status_history.actor_id` NOT NULL | Kept NOT NULL | Creation is always by an authenticated creator; system transitions still pass an actor. |
| 5 | `tickets.reissued_from_id`, `refresh_tokens.replaced_by_id` are `…` (nullable) | Added `@unique` | Prisma enforces one-to-one for these self-relations; semantically each token/ticket is replaced at most once. |
| 6 | `users.student_id` unique (partial, where not null) | `studentId String? @unique` | PostgreSQL treats multiple NULLs as distinct in a unique index, so this is already "unique where not null". |
| 7 | `users.email` citext unique | `String @unique @db.Citext` | Matches ERD `citext`. |
| 8 | `tickets.registration_id` unique (one active ticket per registration) | **Column `@unique` removed**; replaced by partial unique `tickets_active_unique (registration_id) WHERE status = 'ACTIVE'`. `Registration.ticket Ticket?` became `tickets Ticket[]`. | The approved reissue rule (§4.2 T-4) keeps the revoked row *and* adds a new active row for the same registration. A column-unique made reissue impossible. The partial index still guarantees at most one *active* ticket. Added in migration SQL (Prompt 16). |
| 9 | `attendance_corrections.attendance_id` NOT NULL, cascade-deleted | Nullable FK with `onDelete: SetNull`; added `event_id`, `registration_id`, `snapshot` | `UNDO` deletes the attendance row, which cascaded away its own correction history. Snapshot fields keep the audit trail intact (Prompt 17). |

### 13.3 Constraints that live in raw SQL (`prisma/sql/init_constraints.sql`)

Because the Prisma schema DSL cannot express them, these are applied in the initial migration:

- `CREATE EXTENSION pgcrypto`, `citext`.
- `registrations_active_unique` — partial unique `(event_id, user_id) WHERE status NOT IN ('CANCELLED','WITHDRAWN','REJECTED')`.
- `user_roles_global_unique` — partial unique `(user_id, role_id) WHERE department_id IS NULL`.
- CHECKs: `events` (end > start, registration close ≤ start, open < close, capacity ≥ 0, registered_count ≥ 0); `event_sessions` (end > start); `event_payment_configs.fee_amount ≥ 0`; `payment_submissions.amount > 0`; `refunds.amount > 0`; `media_assets.bytes > 0`.

### 13.4 Deliberately NOT implemented (blocked on open decisions)

| Item | Blocked by | Effect on schema |
|---|---|---|
| Duplicate-payment-reference unique index | **D-A resolved** | Global partial unique index `payment_reference_unique` on `(method, reference_normalized)` where `status <> 'REJECTED'`. |
| `tour_group_members` | Post-MVP (§11.2) | Not modelled. (`certificates`, `feedback_*`, and `push_tokens` are implemented — see §14 and `20261220120000_push_tokens`.) |
| Session-level attendance (`attendance_records.session_id`) | **D-12** | Not modelled (event-wide attendance only). |
| Waiting-list capacity semantics | **D-B** | `WAITLISTED` status exists; whether it consumes `registered_count` is a service-layer rule, not a schema change. |

### 13.5 Seeded data (idempotent, `prisma/seed.js`)

- **9 roles**: `SUPER_ADMIN`, `DEPT_ADMIN` (Head of Department), `FACULTY`, `FACULTY_STAFF`, `ORGANIZER` (legacy FACULTY alias), `STUDENT`, `COMMITTEE_MEMBER`, `VOLUNTEER`, `GUEST` with their `scope_type`.
- **10 departments**: English (`ENG`), Computer Science & Engineering (`CSE`), Business Administration (`BBA`), Pharmacy (`PHR`), Biochemistry & Biotechnology (`BBT`), Microbiology (`MIC`), Electrical & Electronics Engineering (`EEE`), Laws (`LAW`), Mechatronics Engineering (`MTE`), Information & Communication Technology (`ICT`).
- **6 categories**: Seminar, Workshop, Conference, Training Session, Department Tour, Cultural Program.
- **No users, no passwords, no demo business data** are seeded — safe for any environment including production.
- Re-running is safe (`upsert` by natural key).

### 13.6 Migration status

- Schema validated (`npx prisma validate`) and client generated (`npx prisma generate`).
- All migrations under `prisma/migrations/`, including
  `20261214120000_approval_rbac_email_certificates`, apply with
  `npx prisma migrate deploy` (CI and production path). Never run `migrate dev`
  against production.
- Integration suites run against a real PostgreSQL; see `./scripts/test-with-db.ps1`.

---

## 14. Additions — 2026-12-14 (approval, event RBAC, email, certificates)

### 14.1 Event approval

- `EventStatus` gains `PENDING_HOD_APPROVAL` and `PENDING_SUPER_ADMIN_APPROVAL`;
  `SUBMITTED` is retained as a legacy status.
- `event_status_history` gains `reviewer_authority`, `stage`, `decision`.
- `events` gains `faculty_registration_enabled` (default false),
  `students_must_register` (default true), `attendance_mandatory` (default false).

### 14.2 Event-scoped RBAC

- `AssignmentType` gains `EVENT_ORGANIZER`, `ATTENDANCE_SCANNER`,
  `REGISTRATION_MANAGER`, `FOOD_MANAGER`, `FINANCE_MANAGER`,
  `CERTIFICATE_MANAGER`, `VOLUNTEER_COORDINATOR`, `EVENT_STAFF`.
- `event_assignments` gains `custom_role_id` (FK → `event_custom_roles`,
  `ON DELETE SET NULL`) and `updated_at`; `assignment_type` is nullable.
  `CHECK` enforces exactly one of `assignment_type` / `custom_role_id`.
- `event_custom_roles` — per-event named permission bundle
  (`permissions JSONB`, unique `(event_id, name)`).
- `event_assignment_history` — append-only `ASSIGNED` / `UPDATED` / `REVOKED`
  rows with an actor and permission snapshot.
- `users.employee_id` (unique, nullable) for faculty/staff lookup.

### 14.3 Email

- `EmailStatus` enum (`PENDING`, `SENT`, `FAILED`, `SKIPPED`).
- `email_outbox` — `dedupe_key` unique, optional `event_id`, recipient, subject,
  template, `payload JSONB`, status, attempts, last error, next attempt, sent time.
  Payload is cleared after successful delivery because it may hold a one-time
  ticket token.

### 14.4 Constraints and indexes

- `event_assignments_role_source_check` (exactly one role source).
- `event_assignments_custom_role_unique` partial unique
  `(event_id, user_id, custom_role_id) WHERE custom_role_id IS NOT NULL`.
- `email_outbox_dedupe_key_key` unique; `(status, next_attempt_at)` and
  `event_id` indexes.
- `event_assignment_history (event_id, created_at)` index.

