# Venue & Room Allocation — Design

**Status:** Implemented.
**Migration:** `prisma/migrations/20261208120000_venues_room_allocation`
**Module:** `src/modules/venues/`
**Tests:** `tests/venues.integration.test.js` (22 cases, real PostgreSQL)

This document describes the room-booking feature added to the event platform and
how it fits the existing authorization model.

---

## 1. Requirement

1. Only a **Head of Department** may request a room for an event organized by
   their department.
2. A **Super Admin** accepts (or rejects) the request.
3. When a room is allocated to an event it shows as **booked** in the mobile app
   and the web dashboard.
4. A Super Admin can **add a room manually**; that room then appears in the venue
   picker during event creation.

---

## 2. Data model

Two new tables, one optional foreign key on `events`, and three supporting
constraints.

### 2.1 `venues` — the bookable catalogue

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `name` | text | unique per department scope (see §2.3) |
| `location` | text | building + room, free text |
| `capacity` | int | optional, `> 0` when present |
| `description` | text | optional |
| `department_id` | uuid FK → `departments` | **null = university-wide room** |
| `status` | `VenueStatus` | `ACTIVE` / `INACTIVE` |
| `created_by` | uuid FK → `users` | who added it |
| `created_at`, `updated_at` | timestamptz | |

### 2.2 `venue_allocations` — the request/approval lifecycle

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `venue_id` | uuid FK → `venues` (Restrict) | |
| `event_id` | uuid FK → `events` (Cascade) | |
| `department_id` | uuid FK → `departments` (Restrict) | denormalized owner for scoping |
| `requested_by` | uuid FK → `users` | the Head of Department |
| `status` | `VenueAllocationStatus` | `PENDING` / `APPROVED` / `REJECTED` / `CANCELLED` |
| `start_at`, `end_at` | timestamptz | booking window (defaults to the event window) |
| `purpose` | text | optional |
| `reviewed_by`, `reviewed_at`, `review_note` | | populated on review |
| `created_at`, `updated_at` | timestamptz | |

### 2.3 Constraints (the part Prisma's DSL cannot express)

These live in the migration SQL and are the real integrity guarantees:

| Constraint | Purpose |
|---|---|
| `venues_department_id_name_key` UNIQUE(department_id, name) | no duplicate room names within a department |
| `venues_university_wide_name_key` UNIQUE(name) WHERE department_id IS NULL | no duplicate university-wide room names (NULL-aware) |
| `venue_allocations_active_event_venue_unique` UNIQUE(event_id, venue_id) WHERE status IN ('PENDING','APPROVED') | an event cannot hold two live requests for the **same** room, but **may** hold requests for several different rooms (parallel sessions) |
| `venue_allocations_time_order_check` CHECK(end_at > start_at) | positive booking window |
| `venue_allocations_no_overlap` **EXCLUDE USING gist** (venue_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&) WHERE status = 'APPROVED' | **double-booking is impossible** — two approved bookings of the same room can never overlap. Requires `btree_gist`. |
| `venues_capacity_positive_check` CHECK(capacity IS NULL OR capacity > 0) | |

The **exclusion constraint** is the key design decision. Checking for overlaps in
application code is not race-proof: two concurrent approval requests can both
read "no conflict" and both commit. PostgreSQL rejects the second at the storage
layer, so even under concurrency exactly one approval wins. The service still
performs a pre-check to return a clean `409 venue_unavailable`, but the database
is the final authority.

### 2.4 Event linkage

`events.venue_id` (nullable FK → `venues`, `ON DELETE SET NULL`) records the
room chosen for the event. The existing `events.venue` free-text column is kept
as a fallback for off-campus or unmanaged locations. On approval of an
allocation, the service sets `events.venue_id` automatically; on cancellation of
the last approved allocation it clears it.

---

## 3. Lifecycle

```
                      Head of Department              Super Admin
                      ─────────────────               ───────────
  create event ──► (optional) choose venue ──► request room ──► PENDING
                                                                  │
                                              approve ◄───────────┤
                                                 │                │
                                                 ▼                ▼
                                             APPROVED          REJECTED
                                                 │
                              HoD/Super Admin cancels
                                                 ▼
                                             CANCELLED
```

Only `APPROVED` makes a room *booked*. `PENDING` is a live request (it reserves
the slot against other requests for the same room via the partial unique index)
but is not shown to participants as booked.

---

## 4. Authorization mapping

The system never checks role names downstream; it checks permission keys and
scopes. The Head-of-Department rule is therefore expressed as a **department
grant of `venue:request`**, and approval as a **global `venue:approve`**.

| Key | Granted to | Effect |
|---|---|---|
| `venue:read` | every role (incl. Student/Guest), ORGANIZER assignment | read the catalogue and a venue's booking state |
| `venue:request` | **DEPT_ADMIN** (department scope) | request a room for an event in their department |
| `venue:cancel` | DEPT_ADMIN (department scope) | cancel their department's request |
| `venue:read_allocations` | DEPT_ADMIN, ORGANIZER assignment | see an event's / department's requests |
| `venue:manage` | SUPER_ADMIN (`*`) | create / update / deactivate venues |
| `venue:approve` | SUPER_ADMIN only | approve / reject requests |

Because `venue:request` is held by `DEPT_ADMIN` at **department** scope, a Head of
Department can only request for an event whose `departmentId` matches a
department they administer. An assigned ORGANIZER cannot request (they manage the
event but the room request is the Head's authority). A Super Admin bypasses the
check through `isSuperAdmin`.

---

## 5. API surface

| Method | Path | Guard | Purpose |
|---|---|---|---|
| GET | `/venues` | `venue:read` | catalogue with `booked` + `nextBooking` |
| GET | `/venues/availability` | `venue:read` | is a room free for `[from,to)`? |
| GET | `/venues/:id` | `venue:read` | venue detail |
| GET | `/venues/:id/schedule` | `venue:read` | upcoming approved bookings |
| POST | `/venues` | `venue:manage` (global) | add a room manually |
| PATCH | `/venues/:id` | `venue:manage` (global) | edit a room |
| DELETE | `/venues/:id` | `venue:manage` (global) | deactivate (blocked if upcoming bookings) |
| GET | `/events/:eventId/allocations` | `venue:read_allocations` \| `venue:request` | an event's requests |
| POST | `/events/:eventId/allocations` | `venue:request` + service department check | request a room |
| GET | `/venue-allocations` | `venue:approve` \| `venue:read_allocations` | scoped request list |
| POST | `/venue-allocations/:id/approve` | `venue:approve` (global) | approve |
| POST | `/venue-allocations/:id/reject` | `venue:approve` (global) | reject (note required) |
| POST | `/venue-allocations/:id/cancel` | `venue:cancel` \| `venue:approve` | cancel |

### Response shape — "booked" state

`GET /venues` and `GET /venues/:id` return each room with:

```json
{
  "id": "...",
  "name": "Main Auditorium",
  "location": "Administrative Building",
  "capacity": 600,
  "status": "ACTIVE",
  "booked": true,
  "nextBooking": {
    "allocationId": "...",
    "eventId": "...",
    "eventTitle": "Annual Seminar",
    "eventSlug": "annual-seminar",
    "startAt": "2026-12-10T09:00:00.000Z",
    "endAt": "2026-12-10T13:00:00.000Z",
    "ongoing": true
  }
}
```

`booked` is `true` only while an approved booking is in progress. `nextBooking`
is the nearest upcoming (or current) approved booking. Both clients render the
same flags, so the mobile app and web dashboard agree without extra requests.

### Event response

Event detail now includes `venueId` and the resolved `venueRef`
(`{ id, name, location, capacity }`), so a client shows the allocated room
without a second call.

---

## 6. Effect on the event lifecycle

- **Create / edit:** `venueId` is accepted and validated (must exist and be
  `ACTIVE`). It records the *intended* room; it is not a booking.
- **Publish:** an event is publishable if it has either a free-text `venue`
  **or** a managed `venueId`. If it references a managed room, that room's
  allocation must be `APPROVED` — otherwise publish fails with
  `422 venue_not_approved`, so the apps never advertise an unconfirmed room.
- **Cancel:** cancelling an allocation clears `events.venue_id` when no other
  approved allocation remains.

---

## 7. Audit & notifications

Every mutation writes an audit row: `venue.create`, `venue.update`,
`venue.deactivate`, `venue.allocation.request`, `venue.allocation.approve`,
`venue.allocation.reject`, `venue.allocation.cancel`. On approve/reject the
requester is notified in-app (`notifyEventUpdate`), fired after commit so a
delivery failure never rolls back the decision.

---

## 8. Seed data

`prisma/seed.js` idempotently seeds four university-wide rooms (Main Auditorium,
Central Seminar Hall, Conference Room, Multipurpose Hall). Administrators add
more through `POST /venues`.
