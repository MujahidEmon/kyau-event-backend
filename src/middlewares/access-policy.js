import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/app-error.js';
import { getPrisma } from '../config/prisma.js';
import { can, canAtAnyScope } from '../modules/access-control/access-control.service.js';

/**
 * Resolve the department a target resource belongs to, from the request.
 * Returns undefined when the resource has no department notion.
 *
 * Routes use different param names, so resolution is path-aware:
 *   - /departments/:id            → the department itself
 *   - /users/:id                  → the user's department
 *   - /events/:eventId            → the event's department
 *   - /registrations/:registrationId → the event's department
 */
async function resolveTargetDepartmentId(req) {
  const prisma = getPrisma();
  const path = req.baseUrl || req.path || '';

  if (req.params.departmentId) return req.params.departmentId;

  if (req.params.eventId) {
    const event = await prisma.event.findUnique({
      where: { id: req.params.eventId },
      select: { departmentId: true },
    });
    return event?.departmentId;
  }

  if (req.params.registrationId) {
    const reg = await prisma.registration.findUnique({
      where: { id: req.params.registrationId },
      select: { event: { select: { departmentId: true } } },
    });
    return reg?.event?.departmentId;
  }

  if (req.params.userId || (req.params.id && /users/.test(path))) {
    const id = req.params.userId || req.params.id;
    const user = await prisma.user.findUnique({ where: { id }, select: { departmentId: true } });
    return user?.departmentId ?? undefined;
  }

  if (req.params.id && /departments/.test(path)) {
    return req.params.id;
  }

  // /events/:id — the event's own department
  if (req.params.id && /events/.test(path)) {
    const event = await prisma.event.findUnique({
      where: { id: req.params.id },
      select: { departmentId: true },
    });
    return event?.departmentId;
  }

  return undefined;
}

/** Resolve the event a target resource belongs to, from the request. */
async function resolveTargetEventId(req) {
  const prisma = getPrisma();
  const path = req.baseUrl || req.path || '';

  if (req.params.eventId) return req.params.eventId;

  // /events/:id — the event itself
  if (req.params.id && /events/.test(path)) return req.params.id;

  if (req.params.registrationId) {
    const reg = await prisma.registration.findUnique({
      where: { id: req.params.registrationId },
      select: { eventId: true },
    });
    return reg?.eventId;
  }

  if (req.params.submissionId) {
    const sub = await prisma.paymentSubmission.findUnique({
      where: { id: req.params.submissionId },
      select: { registration: { select: { eventId: true } } },
    });
    return sub?.registration?.eventId;
  }

  if (req.params.committeeId) {
    const committee = await prisma.committee.findUnique({
      where: { id: req.params.committeeId },
      select: { eventId: true },
    });
    return committee?.eventId;
  }

  return undefined;
}

/**
 * Build the authorization middleware for a permission key (or keys).
 *
 * Scope modes:
 *   - `any`        — pass if the caller holds the key at ANY scope (global,
 *                    department, or event). Used for list endpoints and for
 *                    routes where the service performs the object-level check
 *                    (and returns 404 to avoid leaking existence).
 *   - `department` — resolve the target's department and require the grant there.
 *   - `event`      — resolve the target's event and require the grant there.
 *   - `global`     — global grants only (super-admin style actions).
 *   - `auto`       — resolve both department and event, either may satisfy.
 *
 * Deny by default.
 *
 * @param {string|string[]} required
 * @param {{ mode?: 'all'|'any', scope?: 'global'|'department'|'event'|'any'|'auto', allowSelf?: (args:{req,principal})=>boolean }} [options]
 */
export function policy(required, { mode = 'all', scope = 'auto', allowSelf } = {}) {
  return async function enforcePolicy(req, _res, next) {
    try {
      const principal = req.principal;
      if (!req.auth || !principal) {
        throw new UnauthorizedError();
      }

      if (principal.isSuperAdmin) {
        return next();
      }

      if (allowSelf?.({ req, principal })) {
        return next();
      }

      if (scope === 'any') {
        if (canAtAnyScope(principal, required, { mode })) return next();
        throw new ForbiddenError();
      }

      const departmentId = scope === 'event' || scope === 'global' ? undefined : await resolveTargetDepartmentId(req);
      const eventId = scope === 'department' || scope === 'global' ? undefined : await resolveTargetEventId(req);

      if (scope === 'global') {
        // No target scope may satisfy a global-only action.
        if (canAtAnyScope(principal, required, { mode, globalOnly: true })) return next();
        throw new ForbiddenError();
      }

      if (can(principal, required, { mode, departmentId, eventId })) {
        return next();
      }

      throw new ForbiddenError();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Require an event-scoped permission. Event id comes from `req.params.eventId`
 * (or the caller-supplied option). Services must still perform an independent
 * object-level check.
 */
export function requireEventPermission(permission, options = {}) {
  return policy(permission, { mode: 'all', scope: 'event', ...options });
}

/**
 * Require that the caller owns a user-scoped resource (self).
 * Throws 404 (not 403) for other users' resources to avoid existence leaks.
 */
export function requireSelf(paramName = 'id') {
  return function enforceSelf(req, _res, next) {
    if (!req.auth) return next(new UnauthorizedError());
    if (req.params[paramName] && req.params[paramName] !== req.auth.userId) {
      return next(new NotFoundError());
    }
    return next();
  };
}
