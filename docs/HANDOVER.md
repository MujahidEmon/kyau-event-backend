# Developer Handover

**Audience:** the engineer taking over this backend.
**Status of this document:** describes what is **implemented and tested today**. Nothing planned is presented as done. Where a feature is partial or absent it says so.

- Product source of truth: `PROJECT_CONTEXT.md`
- Narrative API contract: `docs/API-CONTRACT.md`
- Machine-readable contract: `GET /api/v1/openapi.json` (source: `src/docs/openapi.js`)
- Reviews: `docs/INTEGRATION-REVIEW.md`, `docs/SECURITY-AUDIT.md`, `docs/SECURITY-HARDENING.md`

All response examples below were **captured from a running instance** and then
redacted (tokens replaced with `<redacted>`, ids with `<uuid>`, timestamps with
`<timestamp>`). None contain real personal data.

---

## 1. OpenAPI ↔ implementation

The spec and the router are kept in sync **mechanically**, not by discipline.

- `src/routes/registry.js` records every mounted route as the routers load.
- `tests/openapi.test.js` compares that list against `src/docs/openapi.js`
  **in both directions**:
  - documented but not mounted → fail
  - mounted but not documented → fail
- It also asserts public endpoints carry no `security` requirement and
  authenticated ones carry `bearerAuth`.

Current coverage: **88 operations**. If you add a route and forget the spec, the
suite fails — that is the point.

```bash
npx vitest run tests/openapi.test.js
```

---

## 2. Request / response examples (verified)

### 2.1 Envelope

Every response uses one shape.

Success:
```json
{ "success": true, "message": "...", "data": {}, "meta": null }
```

Error:
```json
{ "success": false, "message": "...", "code": "...", "errors": [] }
```

`meta` carries pagination on list endpoints; `errors` appears only on validation
failures.

### 2.2 `POST /api/v1/auth/login` → 200

Request:
```json
{ "email": "student@example.edu", "password": "ExamplePass123" }
```

Response (redacted):
```json
{
  "success": true,
  "message": "Logged in",
  "data": {
    "accessToken": "<redacted>",
    "refreshToken": "<redacted>",
    "accessExpiresIn": 900,
    "refreshExpiresAt": "<timestamp>",
    "user": {
      "id": "<uuid>",
      "fullName": "Example Student",
      "email": "student@example.edu",
      "studentId": null,
      "status": "ACTIVE",
      "department": { "id": "<uuid>", "name": "Example Dept", "code": "EXD1" },
      "roles": [{ "name": "STUDENT", "scopeType": "SELF", "departmentId": null }]
    }
  },
  "meta": null
}
```

> `department` here matches `GET /auth/me`. It was previously `null` because the
> login query omitted the relation; fixed and covered by
> `tests/identity-shape.test.js`.

### 2.3 `GET /api/v1/auth/me` → 200

Returns identity **plus the caller's effective permission keys** — useful for
client-side feature gating (never for enforcement).

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "id": "<uuid>",
    "fullName": "Example Student",
    "status": "ACTIVE",
    "department": { "id": "<uuid>", "name": "Example Dept", "code": "EXD1" },
    "roles": [{ "name": "STUDENT", "scopeType": "SELF", "departmentId": null }],
    "permissions": [
      "payment:read_self", "payment:submit_self", "registration:cancel_self",
      "registration:create_self", "registration:read_self", "user:read_self",
      "user:update_self"
    ]
  }
}
```

### 2.4 `GET /api/v1/events` (public) → 200

Only `PUBLISHED` + `PUBLIC` events are returned. Anonymous callers get the same
result as authenticated ones.

```json
{
  "success": true,
  "message": "OK",
  "data": [
    {
      "id": "<uuid>",
      "title": "Example Seminar",
      "slug": "example-seminar-1",
      "status": "PUBLISHED",
      "visibility": "PUBLIC",
      "audience": "UNIVERSITY",
      "venue": "Main Auditorium",
      "timezone": "Asia/Dhaka",
      "startAt": "<timestamp>",
      "capacity": 100,
      "registeredCount": 1,
      "requiresApproval": false,
      "category": { "id": "<uuid>", "name": "Seminar", "slug": "seminar" },
      "department": { "id": "<uuid>", "name": "Example Dept", "code": "EXD1" },
      "derivedState": { "registrationOpen": true, "ongoing": false }
    }
  ],
  "meta": { "page": 1, "limit": 2, "total": 1, "totalPages": 1 }
}
```

`derivedState` is computed, never stored (see `STATE-TRANSITIONS.md §1.2`).

### 2.5 `POST /api/v1/events/{id}/registrations` → 201

Request body may be `{}` when the event has no custom form fields:
```json
{ "answers": [], "documentMediaIds": [] }
```

```json
{
  "success": true,
  "message": "Registration submitted",
  "data": {
    "id": "<uuid>",
    "eventId": "<uuid>",
    "userId": "<uuid>",
    "status": "CONFIRMED",
    "paymentStatus": "WAIVED",
    "registeredAt": "<timestamp>",
    "confirmedAt": "<timestamp>",
    "cancelledAt": null,
    "answers": [],
    "documents": []
  }
}
```

Free event + `requiresApproval: false` → `CONFIRMED` immediately. On a paid event
`paymentStatus` is `UNPAID` and `status` stays `APPROVED`/`PENDING` until the
payment is verified.

### 2.6 Validation failure → 400

Request `{ "email": "not-an-email" }`:

```json
{
  "success": false,
  "message": "Validation failed",
  "code": "validation_error",
  "errors": [
    { "field": "email", "code": "invalid_format", "message": "Invalid email address" },
    { "field": "password", "code": "invalid_type", "message": "Invalid input: expected string, received undefined" }
  ]
}
```

All failing fields are reported together, not one at a time.

### 2.7 Authorization failure → 403

A student calling `GET /api/v1/users`:

```json
{ "success": false, "message": "You do not have permission to perform this action", "code": "forbidden" }
```

---

## 3. Authentication and refresh flow

### 3.1 Tokens

| | Access token | Refresh token |
|---|---|---|
| Format | JWT (HS256), `iss: kyau-event-api`, `aud: kyau-event-clients` | Opaque random, 48 bytes |
| Carries | `sub` (user id) + `tv` (token version) only | Nothing — it is a lookup key |
| Storage | Client memory | Client secure storage |
| Server storage | None | **SHA-256 hash only** (`refresh_tokens.token_hash`) |
| Lifetime | `JWT_ACCESS_TTL`, default `15m` | `JWT_REFRESH_TTL`, default `7d` |

The JWT deliberately contains **no roles or permissions**. Every request reloads
the user, their roles and their grants from the database
(`middlewares/authenticate.js`). A role change or deactivation takes effect on the
next request, not at expiry.

### 3.2 Login

1. Identifier (`email` **or** `studentId`, exactly one) is resolved.
2. Password verified with bcrypt. Unknown users run a dummy comparison so the
   response time does not reveal whether the account exists.
3. Failure returns `401` with the constant message `Invalid credentials` — same
   for wrong password, unknown user and inactive account. No enumeration.
4. Success issues an access token and a refresh token; only the refresh hash is
   stored, and the raw token is returned once.

Rate limit: 5 attempts / minute per (IP + identifier).

### 3.3 Refresh rotation

`POST /auth/refresh` with `{ "refreshToken": "..." }`.

1. The presented token is hashed and looked up.
2. Inside a transaction, the row is locked (`SELECT … FOR UPDATE`) and re-checked,
   so **two concurrent refreshes cannot both succeed**.
3. On success: a new refresh row is created, the old row gets `revoked_at` and
   `replaced_by_id`, and a new access token is issued.

Rotation success (verified):
```json
{
  "success": true,
  "message": "Token refreshed",
  "data": { "accessToken": "<redacted>", "refreshToken": "<redacted>", "accessExpiresIn": 900, "refreshExpiresAt": "<timestamp>" }
}
```

### 3.4 Reuse detection

Presenting an already-rotated token is treated as theft: the **entire token
family** is revoked and the request returns `409`.

```json
{ "success": false, "message": "Refresh token has been revoked", "code": "refresh_token_reused" }
```

After that, every token in the family — including the legitimately rotated one —
stops working. That is intended.

### 3.5 Revocation triggers

| Action | Effect |
|---|---|
| Logout | Revokes the refresh-token family |
| Password change | Bumps `token_version` (all access tokens die) **and** revokes refresh tokens |
| User deactivated | Bumps `token_version` |
| Refresh reuse | Revokes the family |

`token_version` is compared on every request: a token minted before a bump returns
`401 Token has been revoked`.

---

## 4. Permission and scope model

Authorization is **role × department × event assignment**, deny by default.

### 4.1 Where grants come from (`src/modules/access-control/`)

| Source | Scope | Example |
|---|---|---|
| Role (`role_permissions`) | global / department | `DEPT_ADMIN` → `registration:approve` within their department |
| Event assignment | one event | `PAYMENT_VERIFIER` on event X → `payment:verify` on X only |
| Committee membership | that committee | `LEAD` → `committee:manage_tasks` |

`resolvePrincipal(userId)` reduces all of this to
`{ globalPermissions, departmentPermissions: Map<deptId, Set>, eventPermissions: Map<eventId, Set> }`.

### 4.2 Enforcement, twice

1. **Route level** — `policy('payment:verify', { scope })` in the route file.
2. **Service level** — an independent object check. This is the defense against
   IDOR; a route guard alone is not sufficient.

### 4.3 403 vs 404 (be consistent)

| Situation | Status |
|---|---|
| Caller holds **no** capability at all | `403` |
| Caller has the capability but the target is outside their scope | `404` |
| Caller is a participant asking for someone else's resource | `404` |

404 is used so existence is never disclosed.

### 4.4 Known deviations from the role matrix

These are **intentional, pending product decisions** (see `DECISIONS.md`):

- **D-5**: no role except Super Admin can approve/reject an event. Department
  Admin is the proposed approver but has not been granted it.
- **D-22**: organizers cannot publish their own events.
- **D-10**: only Super Admin records refunds.
- **D-F**: a Department Admin is **not** a payment verifier for their department;
  verifiers must be explicitly assigned per event.

---

## 5. Errors and validation

### 5.1 Status codes

| Code | Meaning |
|---|---|
| 200 / 201 / 204 | success |
| 400 | validation failed (Zod) |
| 401 | missing / invalid / expired token, revoked version |
| 403 | no capability |
| 404 | not found, or outside scope |
| 409 | duplicate, or illegal state transition |
| 422 | business rule rejected it (window closed, amount mismatch…) |
| 429 | rate limited |
| 500 | unexpected — never leaks a stack trace |
| 501 | feature not enabled (waiting list, password reset) |

### 5.2 Validation

- Zod validates **body, query and params** on every route.
- Results are attached to `req.validated`; handlers never read raw input.
  Note: Express 5 makes `req.query` a getter, so validated query lives on
  `req.validated.query`.
- Unknown keys are rejected (`.strict()`), and protected fields on user updates
  (`status`, `passwordHash`, `tokenVersion`, `roles`) return `400` rather than
  being silently dropped — mass-assignment attempts are visible in logs.
- All failing fields are reported at once.

### 5.3 Error codes

Stable `code` values clients can branch on: `validation_error`, `unauthenticated`,
`forbidden`, `not_found`, `invalid_transition`, `duplicate_registration`,
`duplicate_payment_reference`, `capacity_exceeded`, `registration_closed`,
`payment_window_closed`, `amount_mismatch`, `proof_required`,
`payment_method_unavailable`, `not_paid_event`, `ticket_invalid`,
`ticket_revoked`, `ticket_already_used`, `wrong_event`,
`registration_not_confirmed`, `checkin_window_closed`, `rate_limited`,
`refresh_token_reused`, `feature_unavailable`.

---

## 6. File upload and private-file access

### 6.1 Upload

`POST /api/v1/media/uploads`, `multipart/form-data`:

| Field | Value |
|---|---|
| `file` | the file |
| `purpose` | `EVENT_COVER` \| `PAYMENT_PROOF` \| `REGISTRATION_DOCUMENT` \| `SPEAKER_PHOTO` \| `OTHER` |

Validation, in order: MIME allow-list (JPEG/PNG/WebP/PDF), extension allow-list,
size ≤ 5 MB. Multer buffers **in memory**; nothing is written to a public
directory. A spoofed extension with an image MIME is rejected.

Response `201`:
```json
{ "success": true, "message": "File uploaded", "data": { "id": "<uuid>", "purpose": "PAYMENT_PROOF", "bytes": 12345, "format": "png", "isPrivate": true, "storage": "cloudinary" } }
```

`storage` is `cloudinary` when credentials are configured, otherwise `local-dev`.
**Production refuses the local path.**

### 6.2 Storage modes

| `CLOUDINARY_*` set? | Behaviour |
|---|---|
| yes | Private authenticated Cloudinary asset |
| no, `NODE_ENV != production` | Local temp dir, `storage: "local-dev"` |
| no, production | Refuses to start the upload path (private files must not hit local disk) |

### 6.3 Reading a file

There is **no public URL**. `GET /api/v1/media/{id}` returns metadata to its owner
only; payment proofs are readable via
`GET /api/v1/payment-submissions/{id}/proof` by the owner or an **assigned
verifier** — never by a plain Department Admin (SEC-1). The proof response
returns `url: null` plus metadata; a short-lived signed URL is issued only when
managed storage is configured. Staff proof access is audited.

---

## 7. Pagination, filtering, sorting

All list endpoints share the same contract.

| Param | Default | Notes |
|---|---|---|
| `page` | 1 | 1-based |
| `limit` | 20 | max 100; values above are rejected by validation |
| `sort` | per-endpoint default | allow-list only; prefix `-` for descending, comma for multiple |

Response `meta`:
```json
{ "page": 1, "limit": 20, "total": 137, "totalPages": 7 }
```

Sorting is **never** passed through to the query. Each endpoint declares an
allow-list; an unknown field returns `400` with `code: "invalid_sort"`.

Endpoint-specific filters (all optional): `q` (text search), `status`, `role`,
`departmentId`, `categoryId`, `startAfter`, `startBefore`,
`availability=has_capacity`, `paymentStatus`, `method`, `read`, `type`.

CSV export (`/events/{id}/reports/participants.csv`) is capped at 10 000 rows and
says so via `X-Export-Truncated`.

---

## 8. Feature status — implemented / partial / not implemented

### 8.1 Implemented and tested

| Area | Notes |
|---|---|
| Auth | login, refresh rotation, reuse detection, logout, password change, `/auth/me` |
| Authorization | central catalog, role × department × event assignment, deny by default, object-level checks |
| Users | profile, scoped listing, activate/deactivate, role assign/revoke, provisioning with one-time password |
| Departments | CRUD, status, deactivation guard |
| Event categories | list, create (approved six only), toggle |
| Events | CRUD, full lifecycle, approval, publication, registration window, discovery, history |
| Registrations | self-registration, custom forms, eligibility, capacity (transactional), duplicates, review, cancel, history |
| Payments | per-event config, method accounts, submission with proof, duplicate-reference enforcement (global unique index) |
| Payment review | verify / reject / request resubmission / notes, assigned-verifier only, confirmation cascade, refund records |
| Tickets | 256-bit opaque token, hash at rest, auto-issue on confirmation, owner view, staff reissue, revocation |
| Attendance | QR check-in (atomic), manual fallback, corrections, event-scoped staff |
| Committees | committees, members, leads, tasks, least-privilege field control |
| Tours | destination, itinerary, consent flag, single supervisor, groups/vehicles — reusing event registration/payment |
| Notifications | in-app only; emitted after commit, never blocking correctness |
| Reports | registration/payment/attendance/committee summaries, participant list, CSV export |
| Media | private upload, private access |
| Docs | OpenAPI 3.0.3, Swagger UI, drift-guarded by test |

### 8.2 Partial — implemented with a known limitation

| Area | Limitation |
|---|---|
| Tours | **Single** supervisor only (schema has one pair of columns). Multiple supervisors is post-MVP. No per-participant group membership or **seat allocation** (§11.2). |
| Notifications | In-app only. **No push/FCM.** No admin cross-user read endpoint. |
| Reports | Event-scoped only. No institution-wide or department roll-up endpoint. |
| Committee tasks | No attachments, no task history, no notifications on assignment. |
| Refresh tokens | No absolute session lifetime cap or device list. |
| Events | Approval requires Super Admin (D-5 unresolved). |
| Rate limiting | Per-process unless `REDIS_URL` is set. |

### 8.3 Not implemented

| Area | Status |
|---|---|
| Password reset | Returns `501`. No email/SMS provider confirmed (D-3). |
| Public self-registration | Absent by design; account provisioning policy unresolved (D-1). |
| Waiting list | Returns `501` (D-B). `WAITLISTED` exists in the enum but nothing creates it. |
| Certificates | Not modelled. |
| Feedback | Not modelled. |
| Session-level attendance | Not modelled (D-12: event-wide only). |
| Push notifications | Not implemented. |
| Institution-wide / department reports | Not implemented. |
| Public verification pages | Not implemented. |

### 8.4 Operational gaps

| Gap | Impact |
|---|---|
| No CI pipeline | Nothing blocks a broken commit |
| No automated dependency scanning in CI | Manual `npm audit` only |
| No tracing/metrics | Only structured logs + request ids |
| No load testing | Unknown throughput ceiling |
| No independent penetration test | Self-audited only |
| 4 npm advisories in the Prisma CLI toolchain | Dev-only, not request-path |

---

## 9. Running it

```bash
npm install
cp .env.example .env          # fill in real values
npx prisma migrate deploy
npm run prisma:seed           # 7 roles + 6 categories, idempotent
npm run dev                   # http://localhost:4000
npm test                      # needs TEST_DATABASE_URL or DATABASE_URL
```

Tests require a real PostgreSQL — several suites exercise transactions, unique
constraints and concurrency, which cannot be faked meaningfully.

---

## 10. Where to look first

| Question | File |
|---|---|
| What does this endpoint require? | `src/modules/<x>/<x>.routes.js` |
| Why was I denied? | `src/modules/access-control/permissions.constants.js`, then `access-policy.js` |
| What are the legal state changes? | `*.constants.js` in each module + `docs/STATE-TRANSITIONS.md` |
| How do I add an endpoint? | Add the route, then add it to `src/docs/openapi.js` or the docs test fails |
| Something is inconsistent | Check `docs/INTEGRATION-REVIEW.md` and `docs/SECURITY-AUDIT.md` first — it may already be known |
