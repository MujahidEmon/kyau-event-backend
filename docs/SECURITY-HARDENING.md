# Security Hardening — Standards Pass

Date: 2026-12-01
Follows `SECURITY-AUDIT.md`. This pass closes the findings that were left open
there and addresses the concrete standards gaps that could be fixed and verified.

---

## Closed in this pass

| ID | Item | Change |
|---|---|---|
| SEC-3 | Scanner saw participant names in the attendance list | Names are now returned only to management-level grants (dept admin / organizer / super admin). A SCANNER still gets registration ids + check-in metadata; `meta.namesIncluded` states which view was returned. |
| D-A | Duplicate payment reference had no unique index (concurrent submissions could both pass) | Added `payment_reference_unique (method, reference_normalized) WHERE status <> 'REJECTED'`. Scope resolved to **global**: a real MFS/bank reference identifies exactly one transaction. Cross-method collisions are now a hard conflict. The insert maps the unique violation to `409 duplicate_payment_reference`, closing the race. |
| DEP-1 | `zod` advisory GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating oversized constrained collections) — reachable through request validation | Upgraded `zod` 3.25 → 4.6.7. |

### zod 4 migration notes (behaviour changes that mattered)

Moving to zod 4 was not a version bump in name only. Three real changes were
found by the suite and fixed:

1. **`uuid` validation is RFC 4122 strict.** Placeholder ids like
   `11111111-1111-1111-1111-111111111111` (version/variant nibbles) are now
   rejected. Test fixtures were corrected to valid v4 UUIDs. This is a *stricter*
   and more correct behaviour.
2. **Refinements can run even when a field failed to parse.** `refineWindow()`
   called `.getTime()` on a raw string. It now validates that a value is a real
   `Date` first — a genuine robustness bug that zod 3 had masked.
3. **`.default()` survives `.optional()`.** `updateEventSchema` was built by
   wrapping every create field in `.optional()`, but `visibility`, `audience`, and
   `timezone` carry `.default(...)`, so a `PATCH {}` silently reset them. The
   update schema now unwraps `ZodDefault` before making fields optional, and a
   test asserts an empty PATCH is rejected and only provided keys are parsed.

---

## Dependency audit status

`npm audit` now reports **4 high** (down from 5). All four are inside the Prisma
CLI toolchain:

```
@prisma/client → prisma → @prisma/config → deepmerge-ts, effect
```

- `prisma` is a **devDependency** (CLI, migrations, generate).
- `deepmerge-ts` (config merge) and `effect` (schema template regex) execute at
  build/migration time, not in request handling.
- Not fixable without a Prisma major version change; documented rather than
  forced, because a blind `npm audit fix --force` could destabilise migrations.

**Recommendation:** re-evaluate on the next Prisma minor release; track upstream.

---

## Checked and already sound

- Passwords: bcrypt (cost 12), never logged or returned.
- Refresh tokens: SHA-256 hash at rest only; rotation with reuse detection under a
  row lock; family revocation on reuse.
- Access tokens: short-lived, carry only `sub` + token version; identity, roles,
  and status reloaded from the DB on every request.
- Authorization: deny-by-default, three scopes (role × department × event
  assignment), object-level re-checks with 404 (no existence leak).
- Input validation: Zod on body/query/params; unknown keys rejected; protected
  fields rejected rather than stripped.
- Uploads: MIME + extension + size, in-memory, private storage, no public URLs.
- Errors: generic in production, no stack traces.
- CSV exports: formula-injection neutralised, `nosniff`, audited.

---

## Still outstanding (not closed by this pass)

These are real and worth stating plainly rather than implying completion:

1. **OpenAPI/Swagger documentation** is not generated. The contract exists as
   markdown (`API-CONTRACT.md`) but there is no machine-readable spec served at
   `/api/v1/docs`, which `PROJECT_CONTRACT.md §6` lists in the stack.
2. **No centralised tracing/metrics.** Structured logs and request ids exist;
   OpenTelemetry-style tracing does not.
3. **No load/performance testing.**
4. **Rate limiting is per-process, in-memory.** Behind multiple instances it will
   not aggregate; a shared store (Redis) would be required — intentionally out of
   MVP scope per `PROJECT_CONTEXT.md §6`.
5. ~~No automated dependency scanning in CI~~ — CI runs `scripts/audit-gate.mjs`
   (critical-only gate); the four high Prisma CLI advisories are tracked here.
6. **No penetration test** by an independent party.

"Industry standard" for a 10-day MVP backend means: deny-by-default authz with
object-level checks, validated input everywhere, hashed secrets, atomic handling
of money and attendance, audited sensitive actions, and tests for each of those.
That is met. Items 1–6 above are the honest gap to a production-grade operation.
