import { env } from '../../config/env.js';
import { getPrisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { ConflictError, FeatureUnavailableError, UnauthorizedError, ValidationError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { generateOpaqueToken, hashToken, newId } from '../../utils/crypto.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import { signAccessToken } from './token.service.js';

const BCRYPT_ROUNDS = 12;
// A dummy hash lets failed lookups take roughly the same time as real ones,
// reducing user-enumeration via timing.
const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEe.x9nUqAc0u0pNqyL6jX6zGQ1eZx5R7By';

function toSeconds(ttl) {
  // Accepts "15m", "7d", "900s", or a number of seconds.
  if (typeof ttl === 'number') return ttl;
  const match = /^(\d+)([smhd])$/.exec(String(ttl).trim());
  if (!match) return Number.parseInt(ttl, 10) || 0;
  const value = Number.parseInt(match[1], 10);
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[match[2]];
  return value * unit;
}

function refreshExpiry(ttl = env.JWT_REFRESH_TTL) {
  return new Date(Date.now() + toSeconds(ttl) * 1000);
}

function publicUser(user, roles = []) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    studentId: user.studentId,
    employeeId: user.employeeId,
    phone: user.phone,
    avatarMediaId: user.avatarMediaId ?? null,
    status: user.status,
    department: user.department ? { id: user.department.id, name: user.department.name, code: user.department.code } : null,
    roles,
  };
}

/**
 * Authenticate by email or studentId. Returns a signed access token (raw) and
 * a persisted refresh token (raw returned once; hash stored).
 */
export async function login({ email, studentId, password }) {
  const prisma = getPrisma();

  const user = await prisma.user.findFirst({
    where: email ? { email: email.toLowerCase() } : { studentId },
    // Include the department so the login payload matches GET /auth/me and
    // GET /users/me. Without it, clients caching the login response see
    // `department: null` for a user who does have one.
    include: { department: true },
  });

  if (!user) {
    // Equalize timing with a throwaway comparison.
    await verifyPassword(password, DUMMY_HASH).catch(() => {});
    throw new UnauthorizedError('Invalid credentials');
  }

  const passwordOk = await verifyPassword(password, user.passwordHash);
  if (!passwordOk) {
    throw new UnauthorizedError('Invalid credentials');
  }

  if (user.status !== 'ACTIVE') {
    // Same generic message to avoid leaking account state.
    throw new UnauthorizedError('Invalid credentials');
  }

  const accessToken = signAccessToken({ userId: user.id, tokenVersion: user.tokenVersion });
  const refreshToken = await issueRefreshToken(prisma, user.id);

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  const roles = await loadRoles(prisma, user.id);

  return {
    accessToken,
    refreshToken: refreshToken.token,
    accessExpiresIn: toSeconds(env.JWT_ACCESS_TTL),
    refreshExpiresAt: refreshToken.expiresAt,
    user: publicUser(user, roles),
  };
}

async function issueRefreshToken(prisma, userId, familyId = newId()) {
  const token = generateOpaqueToken(48);
  const record = await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      familyId,
      expiresAt: refreshExpiry(),
    },
  });
  return { token, id: record.id, familyId, expiresAt: record.expiresAt };
}

/** How long after rotation the previous refresh token may still be retried. */
const REFRESH_GRACE_MS = 60_000;

/**
 * Rotate a refresh token.
 *
 * - Unknown token → 401.
 * - Expired/revoked/reused token → revoke the whole family and 401
 *   (reuse detection: a rotated token presented again means theft).
 * - Exception: a token rotated within REFRESH_GRACE_MS is treated as a retry.
 * - Otherwise revoke the old row, link it to the replacement, issue a new pair.
 */
export async function refresh(presentedToken) {
  const prisma = getPrisma();
  const tokenHash = hashToken(presentedToken);

  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!stored) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  if (stored.user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Invalid refresh token');
  }

  // Rotate atomically. The reuse/expiry re-check happens INSIDE the transaction
  // with a row lock, so two concurrent refreshes of the same token cannot both
  // succeed (previously the check ran outside the transaction).
  const rawToken = generateOpaqueToken(48);
  let failure = null;
  const rotated = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw`
      SELECT id, revoked_at, replaced_by_id, expires_at, family_id
        FROM refresh_tokens
       WHERE id = ${stored.id}::uuid
         FOR UPDATE
    `;
    const row = locked[0];

    const isReused = row.revoked_at !== null || row.replaced_by_id !== null;
    const isExpired = new Date(row.expires_at).getTime() <= Date.now();

    // A dropped connection loses the new token, and two tabs can refresh at once.
    // Both present a token that was rotated moments ago, so issue another token
    // instead of ending the session. Logout and password changes revoke the whole
    // family, which leaves no live token and is therefore never forgiven here.
    const rotatedJustNow =
      row.replaced_by_id !== null &&
      row.revoked_at !== null &&
      Date.now() - new Date(row.revoked_at).getTime() <= REFRESH_GRACE_MS;
    const isRetry =
      rotatedJustNow &&
      !isExpired &&
      (await tx.refreshToken.count({
        where: { familyId: stored.familyId, revokedAt: null, expiresAt: { gt: new Date() } },
      })) > 0;

    if ((isReused && !isRetry) || isExpired) {
      // Revoke the whole family INSIDE the transaction, then commit it and throw
      // afterwards. Throwing here would roll the revocation back.
      await tx.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      failure = isReused ? 'reused' : 'expired';
      return null;
    }

    const created = await tx.refreshToken.create({
      data: {
        userId: stored.userId,
        tokenHash: hashToken(rawToken),
        familyId: stored.familyId,
        expiresAt: refreshExpiry(),
      },
    });

    if (!isRetry) {
      await tx.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date(), replacedById: created.id },
      });
    }

    return created;
  });

  if (failure) {
    logger.warn({ userId: stored.userId, familyId: stored.familyId }, 'refresh_token_reuse_detected');
    if (failure === 'reused') {
      throw new ConflictError('Refresh token has been revoked', 'refresh_token_reused');
    }
    throw new UnauthorizedError('Refresh token expired');
  }

  const accessToken = signAccessToken({
    userId: stored.userId,
    tokenVersion: stored.user.tokenVersion,
  });

  return {
    accessToken,
    refreshToken: rawToken,
    accessExpiresIn: toSeconds(env.JWT_ACCESS_TTL),
    refreshExpiresAt: rotated.expiresAt,
  };
}

/**
 * Revoke the supplied refresh token's family (logout). Idempotent: an unknown
 * or already-revoked token still resolves successfully — logout must not leak
 * whether a token was valid.
 */
export async function logout(rawToken, userId = null) {
  if (!rawToken) return;
  const prisma = getPrisma();

  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    select: { familyId: true, userId: true },
  });

  if (!stored) return;
  // A caller may only revoke a refresh token belonging to their own session.
  if (userId && stored.userId !== userId) return;

  await prisma.refreshToken.updateMany({
    where: { familyId: stored.familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Change own password. Verifies the current password, hashes the new one, and
 * bumps `token_version` so every existing access token is invalidated.
 */
export async function changePassword(userId, { currentPassword, newPassword }) {
  const prisma = getPrisma();

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new UnauthorizedError();
  }

  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) {
    throw new ValidationError([
      { field: 'currentPassword', code: 'invalid_password', message: 'Current password is incorrect' },
    ]);
  }

  const passwordHash = await hashPassword(newPassword, BCRYPT_ROUNDS);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    }),
    // Revoke all refresh tokens on password change.
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

/**
 * Public self-registration (D-1 resolved, opt-in via ALLOW_SELF_REGISTRATION).
 *
 * Creates a PENDING STUDENT account. Pending accounts cannot log in until an
 * administrator activates them (see PATCH /users/{id}/status) — self-registration
 * never grants immediate access.
 */
export async function registerSelf(input, { ip = null } = {}) {
  if (!env.ALLOW_SELF_REGISTRATION) {
    throw new FeatureUnavailableError(
      'Self-registration is disabled: accounts are created by an administrator (D-1)',
    );
  }

  const prisma = getPrisma();

  const clash = await prisma.user.findFirst({
    where: {
      OR: [
        ...(input.email ? [{ email: input.email.toLowerCase() }] : []),
        ...(input.studentId ? [{ studentId: input.studentId }] : []),
      ],
    },
    select: { id: true },
  });
  if (clash) {
    throw new ConflictError('A user with that email or studentId already exists', 'user_exists');
  }

  if (input.departmentId) {
    const department = await prisma.department.findUnique({ where: { id: input.departmentId }, select: { id: true } });
    if (!department) {
      throw new ValidationError([{ field: 'departmentId', code: 'invalid', message: 'Department not found' }]);
    }
  }

  const studentRole = await prisma.role.findUnique({ where: { name: 'STUDENT' }, select: { id: true } });
  const passwordHash = await hashPassword(input.password, BCRYPT_ROUNDS);

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        fullName: input.fullName,
        email: input.email?.toLowerCase(),
        studentId: input.studentId,
        phone: input.phone,
        departmentId: input.departmentId,
        passwordHash,
        status: 'PENDING',
      },
      select: { id: true, fullName: true, email: true, studentId: true, status: true },
    });
    if (studentRole) {
      await tx.userRole.create({ data: { userId: created.id, roleId: studentRole.id } });
    }
    await recordAudit(
      { actorId: null, action: 'auth.self_register', targetType: 'user', targetId: created.id, after: { status: 'PENDING' }, ip },
      tx,
    );
    return created;
  });

  return user;
}

/**
 * Complete an admin-issued password reset.
 *
 * The raw token is generated by POST /users/{id}/password-reset (no email
 * provider required — D-3). Using it sets the new password, marks the token
 * used, bumps token_version and revokes every refresh token.
 */
export async function resetPassword({ token, newPassword }) {
  const prisma = getPrisma();
  const tokenHash = hashToken(token);

  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, expiresAt: true, usedAt: true },
  });

  if (!record || record.usedAt || new Date(record.expiresAt).getTime() <= Date.now()) {
    throw new ValidationError([{ field: 'token', code: 'invalid_token', message: 'Reset token is invalid or expired' }]);
  }

  const passwordHash = await hashPassword(newPassword, BCRYPT_ROUNDS);

  await prisma.$transaction(async (tx) => {
    // Claim the single-use token atomically; a concurrent request loses the race.
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new ValidationError([{ field: 'token', code: 'invalid_token', message: 'Reset token is invalid or expired' }]);
    }
    await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditLog.create({
      data: {
        action: 'auth.password_reset',
        targetType: 'user',
        targetId: record.userId,
        outcome: 'SUCCESS',
      },
    });
  });
}

export async function loadRoles(prisma, userId) {
  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    include: { role: true },
  });
  return userRoles.map((ur) => ({
    name: ur.role.name,
    scopeType: ur.role.scopeType,
    departmentId: ur.departmentId,
  }));
}

export async function getProfile(userId) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { department: true },
  });
  if (!user) {
    throw new UnauthorizedError();
  }
  const roles = await loadRoles(prisma, userId);
  const { resolvePrincipal, flattenPermissions, scopedPermissions } = await import('../access-control/access-control.service.js');
  const principal = await resolvePrincipal(userId);
  const ownEvents = principal.isSuperAdmin
    ? await prisma.event.findMany({ where: { createdById: userId }, select: { id: true } })
    : [];
  return {
    ...publicUser(user, roles),
    permissions: flattenPermissions(principal),
    scopes: scopedPermissions(principal, { ownEventIds: ownEvents.map((event) => event.id) }),
  };
}

export { publicUser, toSeconds };
