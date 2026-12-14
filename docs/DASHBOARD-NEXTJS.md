# Building the Dashboard with Next.js

**Audience:** the engineer building the Next.js (App Router) dashboard against this API.
**Source of truth:** `src/docs/openapi.js` (OpenAPI 3.0.3) and `src/modules/**/**.routes.js`.
**Machine-readable contract:** `GET /api/v1/openapi.json` · interactive UI at `/api/v1/docs` (dev only).

This document is derived from the actual router + service code, not from intent. If something here
disagrees with a route file, the route file wins — open an issue and we fix the doc.

---

## 0. Is the backend ready for the dashboard?

**Yes, for the implemented surface.** The server boots, connects to PostgreSQL, seeds, and the full
suite (577 tests / 42 files) is green with `eslint` clean. You can build the entire primary journey
plus dashboard analytics, feedback and certificates today:

> login → browse events → register → submit payment proof → staff verifies → ticket issued →
> QR check-in → reports/export.

**But scope the UI honestly** — some features are deliberately gated behind product decisions and
return `501` or are restricted:

| Feature | Backend state | What the dashboard should do |
|---|---|---|
| Password reset | Admin-issued (`POST /users/{id}/password-reset` → token; `POST /auth/password/reset`). Email forgot is `501`. | Hide "forgot by email"; provide an admin "issue reset link" action |
| Waiting list | Implemented (`events.allowWaitlist`; `POST /registrations/{id}/waitlist`) | Show waitlist actions; handle `capacity_exceeded` on approve |
| Certificates | Implemented (config, issue/revoke/reissue, PDF, public verify) | Build the certificate screens; gate by `certificate:*` |
| Feedback | Implemented (form config, submit, summary) | Build feedback screens; gate summary by `feedback:read_summary` |
| Dashboard | Implemented (`/dashboard`, `/dashboard/departments/{id}`, `/dashboard/institution`) | Drive the overview landing page; no client-side aggregation needed |
| Event approval | Super Admin only (decision D-5 open) | Show Approve/Reject only to `SUPER_ADMIN` |
| Publish own events | Organizers cannot (D-22) | Gate publish by `event:publish` |
| Refunds | Super Admin records only (D-10) | Gate by `payment:record_refund` |
| Payment verification | Only **event-assigned verifiers** — not Dept Admin (D-F) | Gate by `payment:verify` |
| Push notifications | In-app only (no FCM) | Poll `/notifications` or refetch on focus |
| Institution-wide reports | Implemented (`/reports/institution/summary`, `report:read_any`) | Super-Admin-only screen |

Everything below assumes **only the implemented endpoints**.

---

## 1. Base URL, environment, CORS

| Item | Value |
|---|---|
| Local base URL | `http://localhost:4000/api/v1` |
| Production | set `NEXT_PUBLIC_API_BASE_URL` to the deployed origin + `/api/v1` |
| Auth scheme | `Authorization: Bearer <accessToken>` |
| Content type | `application/json` (except uploads = `multipart/form-data`) |

`src/config/env.js`:

- `CORS_ORIGINS` defaults to `*`. Because the API uses **Bearer tokens** (not cookies),
  `credentials` is **disabled** when the origin list is `*` (SEC-2). That is fine for a pure
  client-side fetch setup.
- If you build a **BFF** (Next.js Route Handlers that store tokens in httpOnly cookies), set
  `CORS_ORIGINS=http://localhost:3000` explicitly on the backend, and only then does
  `credentials: true` apply.
- Rate limit default: `100` requests / `15 min` per IP, plus stricter limits on login (5/min) and
  refresh. A `429` returns `code: "rate_limited"`.

`.env.local` for the dashboard:

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/api/v1
```

---

## 2. The response envelope (every endpoint)

Success:

```json
{ "success": true, "message": "OK", "data": {}, "meta": null }
```

Error:

```json
{ "success": false, "message": "Validation failed", "code": "validation_error", "errors": [] }
```

- `meta` is pagination on list endpoints: `{ page, limit, total, totalPages }`.
- `errors` only appears on `400` validation failures: `[{ field, code, message }]`.
- `204 No Content` responses have **no body** (logout, deletes, mark-all-read) — do not try to
  `res.json()` them.

Type this once and reuse it:

```ts
// lib/types.ts
export interface ApiEnvelope<T> {
  success: boolean;
  message: string;
  data: T;
  meta: PaginationMeta | null;
}
export interface PaginationMeta { page: number; limit: number; total: number; totalPages: number }

export interface ApiErrorBody {
  success: false;
  message: string;
  code?: string;
  errors?: { field: string; code: string; message: string }[];
}
```

---

## 3. Authentication

### 3.1 Token model

| | Access token | Refresh token |
|---|---|---|
| Format | JWT (HS256) | Opaque random string |
| Contains | `sub`, `tv` only — **no roles/permissions** | nothing (it is a lookup key) |
| Lifetime | `JWT_ACCESS_TTL`, default **15m** | `JWT_REFRESH_TTL`, default **7d** |
| Client storage | memory (recommended) | secure storage / httpOnly cookie |
| Sent as | `Authorization: Bearer` header | JSON body to `/auth/refresh` |

The JWT carries no authorization claims. **Every request reloads roles/permissions server-side**, so a
role change takes effect on the next request. Do not decode the JWT and trust it for gating — call
`/auth/me` for the authoritative permission list.

### 3.2 Login

`POST /auth/login` — send **exactly one** of `email` or `studentId`, plus `password` (8–128 chars).

```json
{ "email": "student@example.edu", "password": "ExamplePass123" }
```

Response `data`: `{ accessToken, refreshToken, accessExpiresIn, refreshExpiresAt, user }`.
The `user` object includes `department` and `roles: [{ name, scopeType, departmentId }]`.

Failure is always `401` with `code: "unauthenticated"` and the constant message
`Invalid credentials` — identical for wrong password, unknown user, inactive account. Do not
try to distinguish these in the UI.

### 3.3 Refresh rotation (single-flight!)

`POST /auth/refresh` with `{ refreshToken }` returns a **new** access + refresh pair. The old refresh
token is revoked immediately. If an already-rotated token is presented, the **entire token family is
revoked** and the call returns `409` `code: "refresh_token_reused"` — after which the user is fully
logged out.

**Consequence for the client:** two parallel requests must never both trigger a refresh with the same
token. Implement a single-flight refresh (one shared promise) — see §4.3.

### 3.4 Logout / password change

- `POST /auth/logout` (Bearer) with optional `{ refreshToken }` → `204`, revokes the family.
- `POST /auth/password/change` (Bearer) with `{ currentPassword, newPassword }` → `204`. This bumps
  `tokenVersion`, so **all** live access tokens die. Force a re-login in the client.

### 3.5 Storage strategy — pick one

**Option A — client-side (simplest).** Access token in memory, refresh token in `localStorage`.
Simple, but `localStorage` is XSS-readable. Acceptable only if you strictly sanitise content and
have a CSP.

**Option B — BFF (recommended for production).** Next.js Route Handlers (`/api/auth/login`,
`/api/auth/refresh`) call the backend, then set both tokens as `httpOnly; Secure; SameSite=Lax`
cookies scoped to the Next app. The browser never sees the raw tokens. Requires
`CORS_ORIGINS` to name the dashboard origin.

The rest of this doc compiles against **Option A** (a browser-side Axios/fetch client), because it is
the least ceremony. The swap to BFF is localized to the token get/set helpers.

---

## 4. API client (copy this)

`lib/api.ts` — one Axios instance, auto-refresh with single-flight, typed errors.

```ts
import axios, { AxiosError, AxiosInstance } from 'axios';

const BASE = process.env.NEXT_PUBLIC_API_BASE_URL!;

let accessToken: string | null = null;
let refreshToken: string | null = null;

export const tokenStore = {
  get access() { return accessToken; },
  get refresh() { return refreshToken; },
  set(pair: { accessToken: string; refreshToken: string }) {
    accessToken = pair.accessToken;
    refreshToken = pair.refreshToken;
    if (typeof window !== 'undefined') localStorage.setItem('refreshToken', pair.refreshToken);
  },
  hydrate() {
    if (typeof window !== 'undefined') refreshToken = localStorage.getItem('refreshToken');
  },
  clear() {
    accessToken = null; refreshToken = null;
    if (typeof window !== 'undefined') localStorage.removeItem('refreshToken');
  },
};

export const api: AxiosInstance = axios.create({ baseURL: BASE });

api.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

// ---- Single-flight refresh ------------------------------------------------
let refreshPromise: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  if (!refreshToken) throw new Error('no-refresh-token');
  // Every concurrent caller awaits the same promise — prevents family revocation.
  refreshPromise ??= axios
    .post(`${BASE}/auth/refresh`, { refreshToken })
    .then((res) => {
      const data = res.data.data;
      tokenStore.set({ accessToken: data.accessToken, refreshToken: data.refreshToken });
      return data.accessToken as string;
    })
    .finally(() => { refreshPromise = null; });
  return refreshPromise;
}

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const original = error.config as any;
    const status = error.response?.status;

    // Only 401 with a refresh token, and only once per request → try refresh.
    if (status === 401 && refreshToken && !original._retried) {
      original._retried = true;
      try {
        const newAccess = await refreshAccessToken();
        original.headers.Authorization = `Bearer ${newAccess}`;
        return api(original);
      } catch {
        tokenStore.clear();
        if (typeof window !== 'undefined') window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  },
);

// Normalises any error into { message, code, errors }.
export function toApiError(err: unknown): { message: string; code?: string; fieldErrors: Record<string, string> } {
  const e = err as AxiosError<any>;
  const body = e.response?.data;
  const fieldErrors: Record<string, string> = {};
  for (const f of body?.errors ?? []) fieldErrors[f.field] = f.message;
  return {
    message: body?.message ?? e.message ?? 'Something went wrong',
    code: body?.code,
    fieldErrors,
  };
}
```

> Mount `tokenStore.hydrate()` once on app start (e.g. in a top-level client provider).

---

## 5. Next.js App Router structure

A route-group layout works well; auth lives in a client provider, heavy lists stay client-fetched
(or move to Server Components reading cookies in the BFF variant).

```
app/
├─ layout.tsx                     # root, wraps <QueryProvider> + <AuthProvider>
├─ (auth)/
│  └─ login/page.tsx              # public
├─ (dashboard)/
│  ├─ layout.tsx                  # guards: redirect to /login if unauthenticated
│  ├─ page.tsx                    # overview / role-aware landing
│  ├─ events/
│  │  ├─ page.tsx                 # public discovery (server-fetchable)
│  │  ├─ [id]/page.tsx            # detail + register CTA
│  │  └─ manage/…
│  ├─ registrations/…
│  ├─ payments/…
│  ├─ attendance/…
│  ├─ committees/…
│  ├─ users/…                     # staff only
│  ├─ departments/…               # super admin
│  └─ reports/…
└─ api/
   └─ auth/…                      # (Option B BFF route handlers only)
lib/
├─ api.ts                         # Axios client (§4)
├─ types.ts                       # envelope + domain types
├─ permissions.ts                 # PERMISSION_KEYS mirror + helpers
└─ auth-context.tsx               # AuthProvider / useAuth / usePermissions
```

Suggested stack: **TanStack Query** for fetching/caching, **react-hook-form + zod** for forms
(the backend is also Zod, so mirror the `errors` shape), **Tailwind + shadcn/ui** for UI.

---

## 6. Auth context + permission gating

The authoritative permission list comes from `GET /auth/me` → `data.permissions: string[]`.
**Never gate purely on role name** — gate on permission keys. Super admins (`SUPER_ADMIN`) resolve to
all keys server-side, so `/auth/me` already returns a full list for them.

```tsx
// lib/auth-context.tsx
'use client';
import { createContext, useContext, useEffect, useState } from 'react';
import { api, tokenStore } from './api';

interface Me {
  id: string; fullName: string; status: string;
  department: { id: string; name: string; code: string } | null;
  roles: { name: string; scopeType: string; departmentId: string | null }[];
  permissions: string[];
}
const Ctx = createContext<{ me: Me | null; loading: boolean; login: (b: any) => Promise<void>; logout: () => Promise<void> }>(null!);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    tokenStore.hydrate();
    // if we have a refresh token, try to restore the session
    (async () => {
      try {
        if (tokenStore.refresh) {
          await api.post('/auth/refresh', { refreshToken: tokenStore.refresh });
          const { data } = await api.get('/auth/me');
          setMe(data.data);
        }
      } catch { tokenStore.clear(); }
      finally { setLoading(false); }
    })();
  }, []);

  const login = async (body: any) => {
    const { data } = await api.post('/auth/login', body);
    const d = data.data;
    tokenStore.set({ accessToken: d.accessToken, refreshToken: d.refreshToken });
    const meRes = await api.get('/auth/me');
    setMe(meRes.data.data);
  };

  const logout = async () => {
    try { await api.post('/auth/logout', { refreshToken: tokenStore.refresh }); } finally {
      tokenStore.clear(); setMe(null);
    }
  };

  return <Ctx.Provider value={{ me, loading, login, logout }}>{children}</Ctx.Provider>;
}

export function usePermissions() {
  const { me } = useAuth();
  const set = new Set(me?.permissions ?? []);
  return {
    can: (key: string) => set.has(key),
    canAny: (...keys: string[]) => keys.some((k) => set.has(k)),
  };
}
```

Guard the dashboard group:

```tsx
// app/(dashboard)/layout.tsx
'use client';
import { useAuth } from '@/lib/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !me) router.replace('/login'); }, [loading, me]);
  if (loading) return <div>Loading…</div>;
  return me ? <>{children}</> : null;
}
```

### 6.1 Permission keys you will gate on

Full catalog lives in `src/modules/access-control/permissions.constants.js`. The common ones:

| UI capability | Permission key(s) |
|---|---|
| Register for events | `registration:create_self` |
| My registrations | `registration:read_self` |
| Submit payment | `payment:submit_self` |
| Create/edit events | `event:create`, `event:update` |
| Approve/reject events | `event:approve` / `event:reject` (super admin only today) |
| Publish events | `event:publish` |
| Approve/reject registrations | `registration:approve` / `registration:reject` |
| Configure event payment | `payment:configure` |
| Verify payments | `payment:verify` (+ `payment:read_proof` for the proof) |
| Record refunds | `payment:record_refund` (super admin only) |
| QR check-in | `attendance:checkin` / `attendance:manual_checkin` |
| Attendance reports | `attendance:read_assigned` |
| Manage committees/tasks | `committee:manage`, `committee:manage_tasks` |
| Read/export reports | `report:read_assigned`, `report:read_dept`, `report:export` |
| Manage users | `user:read_dept`, `user:update`, `user:deactivate`, `user:create`, `user:assign_role` |
| Manage departments | `department:create`, `department:update`, `department:deactivate` |
| Manage categories | `category:create`, `category:update` |
| Read audit log | `audit:read` |
| Submit feedback | `feedback:submit_self` |
| Feedback summary | `feedback:read_summary` |
| Issue / reissue certificate | `certificate:issue` |
| Revoke certificate | `certificate:revoke` |
| View own certificate | `certificate:read_self` |
| Dashboard (dept / institution) | `report:read_dept` / `report:read_any` |

> `usePermissions().can()` is for **hiding UI only**. The server enforces everything and may still
> return `403`/`404`; always handle those.

---

## 7. Error handling (clients must branch on `code`)

| Status | When | How to handle |
|---|---|---|
| `400` | Zod validation failed | Map `errors[].field` onto the form |
| `401` | missing/expired/revoked token | refresh once, else log out |
| `403` | caller holds **no** capability | hide action; show "not permitted" |
| `404` | not found **or outside scope** | show "not found" — do not assume it doesn't exist |
| `409` | duplicate / illegal state transition | show `message`, refetch to get real state |
| `422` | business rule rejected (window closed, amount mismatch) | show `message` inline |
| `429` | rate limited | back off, show retry hint |
| `501` | feature unavailable | never offer that action in the UI |
| `500` | unexpected | generic message; log `message`, never show stack |

**403 vs 404 is intentional.** A Dept Admin opening another department's event gets `404` so
existence isn't leaked. Treat both as "not available to you" in the UI.

Stable `code` values to branch on include: `validation_error`, `unauthenticated`, `forbidden`,
`not_found`, `invalid_transition`, `duplicate_registration`, `duplicate_payment_reference`,
`capacity_exceeded`, `registration_closed`, `payment_window_closed`, `amount_mismatch`,
`proof_required`, `payment_method_unavailable`, `not_paid_event`, `ticket_invalid`,
`ticket_revoked`, `ticket_already_used`, `wrong_event`, `registration_not_confirmed`,
`checkin_window_closed`, `rate_limited`, `refresh_token_reused`, `feature_unavailable`.

---

## 8. Pagination, filtering, sorting

Every list endpoint shares the contract:

| Param | Default | Notes |
|---|---|---|
| `page` | 1 | 1-based |
| `limit` | 20 | max 100; above 100 → `400` |
| `sort` | per-endpoint | allow-list only; `-field` desc, comma for multiple; unknown → `400` `invalid_sort` |

Common filters: `q`, `status`, `role`, `departmentId`, `categoryId`, `startAfter`, `startBefore`,
`availability=has_capacity`, `paymentStatus`, `method`, `read`, `type`.

Read `meta` for `{ page, limit, total, totalPages }`. Build a shared `<Pagination>` from it.

---

## 9. Endpoint catalog (implemented)

All paths are relative to `/api/v1`. `security: []` = public, otherwise `Bearer` required.

### Auth
| Method | Path |
|---|---|
| POST | `/auth/login` (public) |
| POST | `/auth/refresh` (public) |
| POST | `/auth/logout` |
| GET | `/auth/me` |
| POST | `/auth/password/change` |
| POST | `/auth/password/forgot` → **501** |
| POST | `/auth/password/reset` → **501** |

### Users
`GET /users/me`, `PATCH /users/me`, `GET /users`, `POST /users`,
`GET|PATCH /users/{id}`, `PATCH /users/{id}/status`,
`GET|POST /users/{id}/roles`, `DELETE /users/{id}/roles/{roleId}`

### Departments
`GET|POST /departments`, `GET|PATCH /departments/{id}`, `PATCH /departments/{id}/status`

### Event categories
`GET|POST /event-categories`, `PATCH /event-categories/{id}`

### Events
`GET /events` (public discovery), `POST /events`, `GET /events/manage/list`,
`GET|PATCH /events/{id}`, `GET /events/{id}/status-history`,
`POST /events/{id}/{submit|approve|reject|publish|cancel|complete|archive}`,
`PATCH /events/{id}/registration-window`

### Sessions & speakers
`GET|POST /events/{eventId}/sessions`, `PATCH|DELETE /events/{eventId}/sessions/{sessionId}`,
`GET|POST /events/{eventId}/speakers`, `PATCH|DELETE /events/{eventId}/speakers/{speakerId}`

### Registrations
`POST|GET /events/{eventId}/registrations`,
`GET|POST /events/{eventId}/registration-form-fields`,
`PATCH|DELETE /events/{eventId}/registration-form-fields/{fieldId}`,
`GET /registrations/me`, `GET /registrations/{id}`,
`GET /registrations/{id}/status-history`, `POST /registrations/{id}/cancel`,
`POST /registrations/{id}/approve`, `POST /registrations/{id}/reject`,
`POST /registrations/{id}/waitlist` → **501**

### Payments
`GET|PUT /events/{eventId}/payment-config`,
`POST /events/{eventId}/payment-config/method-accounts`,
`DELETE /payment-configs/{configId}/method-accounts/{accountId}`,
`GET /events/{eventId}/payment-submissions`,
`POST|GET /registrations/{id}/payments`,
`GET /payment-submissions/{id}`, `GET /payment-submissions/{id}/proof`,
`POST /payment-submissions/{id}/{verify|reject|request-resubmission|notes|under-review}`,
`GET /payment-submissions/{id}/reviews`,
`POST|GET /registrations/{id}/refunds`

### Tickets & attendance
`GET /registrations/{id}/ticket`, `POST /tickets/{ticketId}/reissue`,
`POST /events/{eventId}/attendance/check-in`,
`POST /events/{eventId}/attendance/manual`,
`GET /events/{eventId}/attendance`,
`POST /attendance/{id}/corrections`, `GET /attendance/me`

### Committees & tasks
`GET|POST /events/{eventId}/committees`, `GET /committees/me`,
`GET|PATCH|DELETE /committees/{id}`,
`POST /committees/{id}/members`, `DELETE /committees/{id}/members/{userId}`,
`GET|POST /committees/{id}/tasks`, `PATCH|DELETE /tasks/{id}`

### Tours
`GET|PUT /events/{eventId}/tour`,
`POST /events/{eventId}/tour/itinerary`, `DELETE /events/{eventId}/tour/itinerary/{itemId}`,
`POST /events/{eventId}/tour/groups`, `DELETE /events/{eventId}/tour/groups/{groupId}`

### Notifications & announcements
`GET /notifications`, `POST /notifications/read-all`, `PATCH /notifications/{id}/read`,
`GET|POST /events/{eventId}/announcements`

### Dashboard
`GET /dashboard`, `GET /dashboard/departments/{departmentId}`, `GET /dashboard/institution`

### Reports
`GET /events/{eventId}/reports/{summary|registrations|payments|attendance|committees|participants}`,
`GET /events/{eventId}/reports/participants.csv`,
`GET /reports/departments/{departmentId}/summary`, `GET /reports/institution/summary`

### Feedback
`GET|PUT /events/{eventId}/feedback-form`, `POST /events/{eventId}/feedback`,
`GET /events/{eventId}/feedback/summary`

### Certificates
`GET|PUT /events/{eventId}/certificate-config`, `GET /events/{eventId}/certificates`,
`GET|POST /registrations/{id}/certificate`, `GET /certificates/verify/{code}` (public),
`GET /certificates/{id}/download` (PDF), `POST /certificates/{id}/{revoke|reissue}`

### Users (password reset)
`POST /users/{id}/password-reset` → `{ token, expiresAt }` (deliver out of band)

### Media
`POST /media/uploads` (multipart), `GET /media/{id}` (owner metadata only)

### System
`GET /health` (public), `GET /health/ready` (public, 503 when DB down)

---

## 10. Worked flows (wire these exactly)

### 10.1 Register for an event

```
GET  /events/{id}                              → read requiresApproval, derivedState, custom fields
GET  /events/{id}/registration-form-fields     → render the form
POST /events/{id}/registrations
     body: { answers: [{ formFieldId, value }], documentMediaIds: [] }
```

- Participant is derived from the token — **do not send `userId`** (rejected).
- Free + `requiresApproval:false` → returns `CONFIRMED` immediately.
- Paid → `paymentStatus: "UNPAID"`, status stays `PENDING`/`APPROVED` until payment verified.
- `409 duplicate_registration`, `422 capacity_exceeded`/`registration_closed` — handle explicitly.

### 10.2 Submit a manual payment

```
GET  /events/{id}/payment-config               → fee, methods, proofRequired, deadline
POST /media/uploads   (file, purpose=PAYMENT_PROOF) → get media id  (if proof required)
POST /registrations/{id}/payments
     body: { method: "BKASH", amount: fee, reference: "...", proofMediaId, paidAt }
```

- `amount` must equal the configured fee → `422 amount_mismatch`.
- `reference` is normalised and must be **globally unique** → `409 duplicate_payment_reference`.
- There is **no gateway** — never say "auto-verified". Status becomes `SUBMITTED`/`UNDER_REVIEW`.

### 10.3 Verify a payment (assigned verifier)

```
GET  /events/{eventId}/payment-submissions?status=SUBMITTED
GET  /payment-submissions/{id}/proof            → metadata only, no public URL
POST /payment-submissions/{id}/verify           → confirming cascades registration to CONFIRMED
POST /payment-submissions/{id}/reject           body: { reason }
POST /payment-submissions/{id}/request-resubmission  body: { reason }
```

Confirming a registration requires **both** approval and verified payment. `verifiedAmount` in
reports is `null` unless the caller may read event payments.

### 10.4 Ticket + QR check-in

```
GET  /registrations/{id}/ticket     → { ticketId, token, qrPayload, status }
```

- `qrPayload` is the opaque string to encode in the QR. **Each call refreshes the active token**, so a
  previously screenshotted QR stops working — render it on demand, don't cache forever.
- `409` unless registration is `CONFIRMED`.

Scanner (staff assigned to that event):

```
POST /events/{eventId}/attendance/check-in   body: { token }
```

Atomic one-shot claim — concurrent scans yield exactly one success. Errors: `ticket_already_used`,
`wrong_event`, `ticket_revoked`, `checkin_window_closed`.

### 10.5 Participant list & CSV export

```
GET  /events/{eventId}/reports/participants?page=1&limit=20&status=CONFIRMED
GET  /events/{eventId}/reports/participants.csv   (requires report:export)
```

CSV is `text/csv`. Download via a blob and honor `X-Export-Truncated` (true when the 10 000-row cap
was hit). Cells are neutralised against formula injection server-side.

### 10.6 Event lifecycle

States: `DRAFT → SUBMITTED → APPROVED/REJECTED → PUBLISHED → (CANCELLED | COMPLETED → ARCHIVED)`.

- `POST /events/{id}/submit`
- `POST /events/{id}/approve` / `reject` `{ reason }` — **super admin only today** (D-5)
- `POST /events/{id}/publish`
- `POST /events/{id}/cancel` `{ reason }` — revokes tickets, cancels registrations, notifies participants
- `POST /events/{id}/complete`, `POST /events/{id}/archive`

Illegal transitions → `409 invalid_transition`. Dates/capacity lock once registrations exist (`422`).

---

## 11. File uploads

```ts
const form = new FormData();
form.append('file', file);                 // JPEG/PNG/WebP/PDF, ≤ 5 MB
form.append('purpose', 'PAYMENT_PROOF');    // EVENT_COVER | PAYMENT_PROOF | REGISTRATION_DOCUMENT | SPEAKER_PHOTO | OTHER
const { data } = await api.post('/media/uploads', form); // do NOT set Content-Type manually
const mediaId = data.data.id;
```

Uploads are stored **privately**; the response has no public URL. To display a proof, call
`/payment-submissions/{id}/proof` (owner or assigned verifier) — it returns metadata and, only when
managed storage is configured, a short-lived signed URL. Otherwise build UI that shows metadata.
`GET /media/{id}` is owner-only metadata.

---

## 12. CORS / dev wiring checklist

1. Backend running: `npm run dev` → `http://localhost:4000`.
2. Backend `.env` has `CORS_ORIGINS=*` (dev default) — fine for Bearer fetch from `:3000`.
3. Dashboard `.env.local`: `NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/api/v1`.
4. Seed once: `npx prisma migrate deploy && npm run prisma:seed` (9 roles, 10 departments, 6 categories, 4 venues).
5. If you switch to the **BFF/cookie** approach: set `CORS_ORIGINS=http://localhost:3000` on the
   backend so `credentials: true` is honored, and use `withCredentials` on the browser client.
6. Explore the contract live at `http://localhost:4000/api/v1/docs`.

---

## 13. Gotchas checklist

- [ ] `204` responses have no body — don't parse them.
- [ ] Refresh is **single-flight** or the token family gets revoked (`409`).
- [ ] Don't trust JWT claims for gating; use `/auth/me` `permissions`.
- [ ] `401` → refresh once → else logout. `403` and `404` both mean "not for you".
- [ ] `403` ≠ `404`: outside-scope resources return `404` on purpose.
- [ ] Ticket `token` rotates on every fetch — render QR on demand.
- [ ] Manual payments only — never render "auto-verified".
- [ ] The only `501` still relevant to the dashboard is email-based `/auth/password/forgot`; waitlist and admin-issued reset are implemented.
- [ ] `limit` > 100 is rejected; respect `meta.totalPages`.
- [ ] Uploads: don't set `Content-Type` on `FormData`.
- [ ] Attendance names are hidden unless management grant — check `meta.namesIncluded`.
- [ ] `verifiedAmount` is `null` without payment-read rights — render "—".

---

## 14. Type generation (optional but recommended)

The API ships an OpenAPI 3.0.3 document. Generate types instead of hand-writing them:

```bash
npm i -D openapi-typescript
npx openapi-typescript http://localhost:4000/api/v1/openapi.json -o lib/api-schema.d.ts
```

Then wrap `api` calls with the generated `components['schemas']` types. Because the spec is
drift-guarded by `tests/openapi.test.js`, the generated types stay honest.
