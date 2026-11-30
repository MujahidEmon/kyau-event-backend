import { ForbiddenError, UnauthorizedError } from '../utils/app-error.js';
import { hasAnyPermission, hasPermission } from '../utils/permissions.js';

/**
 * Ensures the request carries an authenticated principal. The authentication
 * middleware (auth module, later) populates `req.auth = { userId, permissions,
 * departmentId, ... }`.
 */
export function requireAuth() {
  return function ensureAuthenticated(req, _res, next) {
    if (!req.auth) {
      return next(new UnauthorizedError());
    }
    return next();
  };
}

/**
 * Reusable authorization middleware. Contains NO hardcoded roles, permissions,
 * or scopes — the caller supplies the required permission keys, and optional
 * object-level checks.
 *
 * @param {string|string[]} required Permission key(s). Arrays require ALL by
 *   default (use `mode: 'any'` to allow any one).
 * @param {object} [options]
 * @param {'all'|'any'} [options.mode='all']
 * @param {(req: import('express').Request) => boolean|Promise<boolean>} [options.check]
 *   Object-level guard (ownership / department / event-assignment). Returning
 *   false denies with 403. This is where IDOR checks plug in.
 */
export function authorize(required, { mode = 'all', check } = {}) {
  return async function authorizeRequest(req, _res, next) {
    try {
      const auth = req.auth;
      if (!auth) {
        throw new UnauthorizedError();
      }

      const granted = auth.permissions ?? [];
      const permitted = mode === 'any' ? hasAnyPermission(granted, required) : hasPermission(granted, required);
      if (!permitted) {
        throw new ForbiddenError();
      }

      if (check) {
        const allowed = await check(req);
        if (!allowed) {
          throw new ForbiddenError();
        }
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}
