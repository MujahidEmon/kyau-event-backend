import { getPrisma } from '../config/prisma.js';
import { UnauthorizedError } from '../utils/app-error.js';
import { verifyAccessToken } from '../modules/auth/token.service.js';
import { resolvePrincipal } from '../modules/access-control/access-control.service.js';

function extractBearer(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const [scheme, token] = header.split(' ');
  if (!/^Bearer$/i.test(scheme) || !token) return null;
  return token;
}

/**
 * Verifies the access token, loads the minimal user context from the database,
 * and attaches `req.auth = { userId, departmentId, tokenVersion, permissions }`.
 *
 * A token whose `tv` (token-version) claim no longer matches the user's current
 * `token_version` is rejected — this is how password changes, deactivation, and
 * forced logout invalidate already-issued access tokens.
 */
export function authenticate() {
  return async function authenticateRequest(req, _res, next) {
    try {
      const token = extractBearer(req);
      if (!token) {
        throw new UnauthorizedError();
      }

      let decoded;
      try {
        decoded = verifyAccessToken(token);
      } catch {
        throw new UnauthorizedError('Invalid or expired access token');
      }

      const prisma = getPrisma();
      const user = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: {
          id: true,
          departmentId: true,
          status: true,
          tokenVersion: true,
          userRoles: { select: { role: { select: { name: true } } } },
        },
      });

      if (!user || user.status !== 'ACTIVE') {
        throw new UnauthorizedError('Invalid or expired access token');
      }

      if (decoded.tv !== user.tokenVersion) {
        throw new UnauthorizedError('Token has been revoked');
      }

      req.auth = {
        userId: user.id,
        departmentId: user.departmentId,
        tokenVersion: user.tokenVersion,
        roles: user.userRoles.map((ur) => ur.role.name),
      };

      // Resolve effective grants (role × department × event assignment ×
      // committee). Authorization middleware consumes req.principal only.
      req.principal = await resolvePrincipal(user.id);

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Optional authentication: attaches `req.auth` when a valid bearer token is
 * present, but never rejects. Useful for endpoints that personalize output.
 */
export function optionalAuthenticate() {
  return async function optionalAuth(req, _res, next) {
    const token = extractBearer(req);
    if (!token) return next();
    try {
      const decoded = verifyAccessToken(token);
      const prisma = getPrisma();
      const user = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: { id: true, departmentId: true, status: true, tokenVersion: true },
      });
      if (user && user.status === 'ACTIVE' && decoded.tv === user.tokenVersion) {
        req.auth = {
          userId: user.id,
          departmentId: user.departmentId,
          tokenVersion: user.tokenVersion,
          roles: [],
        };
        req.principal = await resolvePrincipal(user.id);
      }
    } catch {
      // ignore — optional
    }
    return next();
  };
}
