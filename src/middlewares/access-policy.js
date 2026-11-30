import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/app-error.js';
import { getPrisma } from '../config/prisma.js';
import { can } from '../modules/access-control/access-control.service.js';

/**
 * Resolve the department a target resource belongs to, from the request.
 * Returns undefined when the resource has no department notion.
 */
async function resolveTargetDepartmentId(req) {
  const prisma = getPrisma();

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

  if (req.params.userId || req.params.id) {
    const id = req.params.userId || req.params.id;
    // Only treat {id} as a user when the route is a user route; otherwise skip.
    if (req.baseUrl?.includes('/users') || req.params.userId) {
      const user = await prisma.user.findUnique({ where: { id }, select: { departmentId: true } });
      return user?.departmentId ?? undefined;
    }
  }

  return undefined;
}

/** Resolve the event a target resource belongs to, from the request. */
async function resolveTargetEventId(req) {
  const prisma = getPrisma();

  if (req.params.eventId) return req.params.eventId;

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
 * Scope is resolved from the request:
 *   - `department` — the target's department (from params/DB).
 *   - `event`      — the target's event (from params/DB).
 * Department and event grants are both considered. Deny by default.
 *
 * @param {string|string[]} required
 * @param {{ mode?: 'all'|'any', scope?: 'global'|'department'|'event'|'auto', allowSelf?: (req)=>boolean }} [options]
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

      // Self-scoped actions (e.g. read own registration) pass when the caller
      // owns the object; ownership is verified by the caller-supplied check.
      if (allowSelf?.({ req, principal })) {
        return next();
      }

      const departmentId = scope === 'event' ? undefined : await resolveTargetDepartmentId(req);
      const eventId = scope === 'department' ? undefined : await resolveTargetEventId(req);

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
