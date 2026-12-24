import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  FeatureUnavailableError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import { generateOpaqueToken, hashToken } from '../../utils/crypto.js';
import { ROLE_DEFINITIONS } from '../access-control/permissions.constants.js';
import { can } from '../access-control/access-control.service.js';
import { listMyAssignmentsForUser } from '../events/assignments.service.js';
import { recordAudit } from '../audit-logs/audit.service.js';

const SORTABLE = ['fullName', 'email', 'createdAt', 'status'];

// `phone` is deliberately excluded from list projections (L3 in the integration
// review): it is PII and only needed for the user themselves or a detail view.
const PUBLIC_SELECT = {
  id: true,
  fullName: true,
  email: true,
  studentId: true,
  avatarMediaId: true,
  status: true,
  departmentId: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, name: true, code: true } },
  userRoles: { select: { role: { select: { id: true, name: true } }, departmentId: true } },
};

// Self/detail projections may include the phone number.
const SELF_SELECT = { ...PUBLIC_SELECT, phone: true };

/** Departments in which the caller holds a specific permission key. */
function departmentsFor(principal, key) {
  if (!principal) return [];
  return [...principal.departmentPermissions.entries()]
    .filter(([, granted]) => granted.has(key) || granted.has('*'))
    .map(([id]) => id);
}

function hasGlobal(principal, key) {
  return principal.globalPermissions.has(key) || principal.globalPermissions.has('*');
}

function serializeUser(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    studentId: user.studentId,
    phone: user.phone,
    avatarMediaId: user.avatarMediaId ?? null,
    status: user.status,
    department: user.department ?? null,
    roles: (user.userRoles ?? []).map((ur) => ({
      id: ur.role.id,
      name: ur.role.name,
      departmentId: ur.departmentId,
    })),
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export async function getMe(userId) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: SELF_SELECT });
  if (!user) throw new UnauthorizedError();
  return serializeUser(user);
}

export async function updateMe(userId, input, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.user.findUnique({ where: { id: userId }, select: SELF_SELECT });
  if (!before) throw new UnauthorizedError();

  const { currentPassword, ...data } = input;
  if (data.email !== undefined) data.email = data.email.toLowerCase();

  if (data.avatarMediaId) {
    const asset = await prisma.mediaAsset.findUnique({
      where: { id: data.avatarMediaId },
      select: { ownerUserId: true, purpose: true },
    });
    if (!asset || asset.ownerUserId !== userId || asset.purpose !== 'PROFILE_PHOTO') {
      throw new ValidationError([
        {
          field: 'avatarMediaId',
          code: 'invalid_avatar',
          message: 'Profile picture must be a PROFILE_PHOTO file you uploaded',
        },
      ]);
    }
  }

  if (data.email && data.email !== before.email) {
    // Email is the sign-in name: a borrowed, unlocked device must not be enough
    // to take the account over.
    const { passwordHash } = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!currentPassword || !(await verifyPassword(currentPassword, passwordHash))) {
      throw new ValidationError([
        {
          field: 'currentPassword',
          code: currentPassword ? 'invalid_password' : 'required',
          message: currentPassword
            ? 'Current password is incorrect'
            : 'Enter your current password to change your email',
        },
      ]);
    }
    const clash = await prisma.user.findFirst({
      where: { email: data.email, id: { not: userId } },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictError('That email is already in use', 'email_in_use');
    }
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id: userId }, data, select: SELF_SELECT });
      await recordAudit(
        { actorId: userId, action: 'user.update_self', targetType: 'user', targetId: userId, before: serializeUser(before), after: serializeUser(user), ip },
        tx,
      );
      return serializeUser(user);
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(',') : String(err.meta?.target ?? '');
      if (target.includes('email')) {
        throw new ConflictError('That email is already in use', 'email_in_use');
      }
      throw new ConflictError('That identifier is already in use', 'user_exists');
    }
    throw err;
  }
}

/**
 * List users, constrained to the caller's department scope. A Dept Admin that
 * requests another department (or none) is either forced to their own department
 * or denied — never allowed to read across departments.
 */
export async function listUsers(query, principal) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const orderBy = buildOrderBy(query.sort, SORTABLE, { defaultSort: 'fullName' }) ?? [{ fullName: 'asc' }];

  let allowedDepartments = null;
  if (!principal.isSuperAdmin && !hasGlobal(principal, 'user:read_dept')) {
    allowedDepartments = departmentsFor(principal, 'user:read_dept');
    if (allowedDepartments.length === 0) {
      throw new ForbiddenError();
    }
    if (query.departmentId) {
      if (!allowedDepartments.includes(query.departmentId)) {
        throw new ForbiddenError();
      }
    } else if (allowedDepartments.length === 1) {
      query = { ...query, departmentId: allowedDepartments[0] };
    }
  }

  const where = {};
  if (query.departmentId) where.departmentId = query.departmentId;
  else if (allowedDepartments) where.departmentId = { in: allowedDepartments };
  if (query.status) where.status = query.status;
  if (query.q) {
    where.OR = [
      { fullName: { contains: query.q, mode: 'insensitive' } },
      { email: { contains: query.q, mode: 'insensitive' } },
      { studentId: { contains: query.q, mode: 'insensitive' } },
    ];
  }
  if (query.role) where.userRoles = { some: { role: { name: query.role } } };

  const [total, rows] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, orderBy, skip, take, select: PUBLIC_SELECT }),
  ]);

  return { data: rows.map(serializeUser), meta: buildPaginationMeta({ page, limit, total }) };
}

function assertCanAccessUser(principal, user, permission = 'user:read_dept') {
  if (principal.isSuperAdmin) return;
  if (
    !user.departmentId ||
    !can(principal, permission, { departmentId: user.departmentId })
  ) {
    // 404 (not 403) so existence is not disclosed across departments.
    throw new NotFoundError('User not found');
  }
}

/** Non-super-admins may not manage global admins, department admins or peers. */
function assertCanManageHigherRole(principal, target) {
  if (principal.isSuperAdmin) return;
  const roleNames = (target.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean);
  if (roleNames.some((name) => ['SUPER_ADMIN', 'ADMIN', 'DEPT_ADMIN'].includes(name))) {
    throw new ForbiddenError('Cannot modify a user with equal or higher privileges');
  }
}

export async function getUser(principal, id) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id }, select: PUBLIC_SELECT });
  if (!user) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, user, 'user:read_dept');
  return serializeUser(user);
}

/**
 * Provision an account.
 *
 * Account provisioning policy is unresolved (D-1) and role assignment by a Dept
 * Admin is unresolved (D-H), so this is denied by default. Super Admin may
 * provision (accounts are admin-created) — callers reach here only via the
 * `user:create` permission, which only Super Admin holds.
 */
export async function createUser(principal, input, { ip } = {}) {
  const prisma = getPrisma();

  if (!principal.isSuperAdmin && (!input.departmentId || !can(principal, 'user:create', { departmentId: input.departmentId }))) {
    throw new ForbiddenError();
  }

  const uniqueRoleIds = [...new Set(input.roleIds ?? [])];
  const requestedRoles = uniqueRoleIds.length ? await assertCanGrantRoles(principal, uniqueRoleIds) : [];
  if (uniqueRoleIds.length && requestedRoles.length !== uniqueRoleIds.length) {
    throw new ValidationError([
      { field: 'roleIds', code: 'unknown_role', message: 'One or more role ids do not exist' },
    ]);
  }

  const clash = await prisma.user.findFirst({
    where: {
      OR: [
        ...(input.email ? [{ email: input.email.toLowerCase() }] : []),
        ...(input.studentId ? [{ studentId: input.studentId }] : []),
      ],
    },
    select: { id: true, email: true, studentId: true },
  });
  if (clash) {
    throw new ConflictError('A user with that email or studentId already exists', 'user_exists');
  }

  // Admin-provisioned accounts get a random initial password that is shown once
  // and must be changed. No known/default passwords are ever created.
  const initialPassword = generateOpaqueToken(9);
  const passwordHash = await hashPassword(initialPassword);

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        fullName: input.fullName,
        email: input.email?.toLowerCase(),
        studentId: input.studentId,
        phone: input.phone,
        departmentId: input.departmentId,
        passwordHash,
        status: 'ACTIVE',
      },
      select: { id: true },
    });

    if (requestedRoles.length) {
      await tx.userRole.createMany({
        data: requestedRoles.map((role) => ({
          userId: user.id,
          roleId: role.id,
          departmentId: input.departmentId ?? null,
          assignedById: principal.userId,
        })),
        skipDuplicates: true,
      });
    }

    const full = await tx.user.findUnique({ where: { id: user.id }, select: PUBLIC_SELECT });
    await recordAudit(
      { actorId: principal.userId, action: 'user.create', targetType: 'user', targetId: full.id, after: serializeUser(full), ip },
      tx,
    );

    return full;
  });

  return { user: serializeUser(created), initialPassword };
}

async function assertCanGrantRoles(principal, roleIds) {
  const prisma = getPrisma();
  const roles = await prisma.role.findMany({ where: { id: { in: roleIds } } });

  if (principal.isSuperAdmin) return roles;

  // A non-super-admin may only grant roles whose scope is not broader than their
  // own. Department roles require department scope; global roles are forbidden.
  for (const role of roles) {
    const def = ROLE_DEFINITIONS[role.name];
    if (!def) throw new ForbiddenError('Cannot assign an unknown role');
    if (def.scope === 'GLOBAL') throw new ForbiddenError('Cannot assign a global role');
  }
  return roles;
}

export async function updateUser(principal, id, input, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.user.findUnique({ where: { id }, select: PUBLIC_SELECT });
  if (!before) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, before, 'user:update');
  assertCanManageHigherRole(principal, before);

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.update({ where: { id }, data: input, select: PUBLIC_SELECT });
    await recordAudit(
      { actorId: principal.userId, action: 'user.update', targetType: 'user', targetId: id, before: serializeUser(before), after: serializeUser(user), ip },
      tx,
    );
    return serializeUser(user);
  });
}

/**
 * Activate/deactivate. Deactivation bumps `token_version` to revoke live access
 * tokens. A Dept Admin cannot deactivate a user holding a role broader than
 * their own (e.g. a Super Admin or another Dept Admin).
 */
export async function updateUserStatus(principal, id, status, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.user.findUnique({
    where: { id },
    select: { ...PUBLIC_SELECT, tokenVersion: true },
  });
  if (!before) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, before, 'user:deactivate');
  assertCanManageHigherRole(principal, before);

  if (id === principal.userId && status === 'INACTIVE') {
    throw new ForbiddenError('You cannot deactivate your own account');
  }

  if (before.status === status) return serializeUser(before);

  if (status === 'INACTIVE' && before.userRoles?.some((ur) => ur.role.name === 'SUPER_ADMIN')) {
    const otherActiveSuperAdmins = await prisma.userRole.count({
      where: {
        role: { name: 'SUPER_ADMIN' },
        userId: { not: id },
        user: { is: { status: 'ACTIVE' } },
      },
    });
    if (otherActiveSuperAdmins === 0) {
      throw new ConflictError(
        'At least one active Super Admin account must remain',
        'last_super_admin',
      );
    }
  }

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id },
      data: {
        status,
        ...(status === 'INACTIVE' ? { tokenVersion: { increment: 1 } } : {}),
      },
      select: PUBLIC_SELECT,
    });
    await recordAudit(
      { actorId: principal.userId, action: 'user.status', targetType: 'user', targetId: id, before: { status: before.status }, after: { status }, ip },
      tx,
    );
    return serializeUser(user);
  });
}

/**
 * Assign a role. Guards: cannot assign a role broader than the caller's; no
 * self-escalation; Super Admin only by default (Dept Admin role assignment is
 * open decision D-H, denied until decided).
 */
export async function assignRole(principal, id, input, { ip } = {}) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, departmentId: true } });
  if (!user) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, user, 'user:assign_role');

  const role = await prisma.role.findUnique({ where: { id: input.roleId } });
  if (!role) throw new NotFoundError('Role not found');

  const def = ROLE_DEFINITIONS[role.name];
  if (!def) throw new ForbiddenError('Cannot assign an unknown role');

  if (!principal.isSuperAdmin) {
    if (def.scope === 'GLOBAL') throw new ForbiddenError('Cannot assign a global role');
    const deptId = input.departmentId ?? user.departmentId;
    if (!deptId || !can(principal, 'user:assign_role', { departmentId: deptId })) {
      throw new ForbiddenError();
    }
  }

  if (user.id === principal.userId && def.scope === 'GLOBAL') {
    throw new ForbiddenError('Cannot escalate your own privileges');
  }

  const departmentId = input.departmentId ?? (def.scope === 'DEPARTMENT' ? user.departmentId : null);

  const existing = await prisma.userRole.findFirst({
    where: { userId: id, roleId: role.id, departmentId: departmentId ?? null },
  });
  if (existing) throw new ConflictError('Role already assigned', 'role_already_assigned');

  return prisma.$transaction(async (tx) => {
    await tx.userRole.create({
      data: { userId: id, roleId: role.id, departmentId: departmentId ?? null, assignedById: principal.userId },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'user.role.assign', targetType: 'user', targetId: id, after: { role: role.name, departmentId: departmentId ?? null }, ip },
      tx,
    );
    return { userId: id, role: { id: role.id, name: role.name }, departmentId: departmentId ?? null };
  });
}

export async function revokeRole(principal, id, roleId, { ip } = {}) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, departmentId: true, status: true } });
  if (!user) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, user, 'user:assign_role');

  const assignment = await prisma.userRole.findFirst({ where: { userId: id, roleId } });
  if (!assignment) throw new NotFoundError('Role assignment not found');

  const role = await prisma.role.findUnique({ where: { id: roleId } });

  if (role?.name === 'SUPER_ADMIN' && user.status === 'ACTIVE') {
    const otherActiveSuperAdmins = await prisma.userRole.count({
      where: {
        role: { name: 'SUPER_ADMIN' },
        userId: { not: id },
        user: { is: { status: 'ACTIVE' } },
      },
    });
    if (otherActiveSuperAdmins === 0) {
      throw new ConflictError(
        'At least one active Super Admin account must remain',
        'last_super_admin',
      );
    }
  }

  return prisma.$transaction(async (tx) => {
    await tx.userRole.delete({ where: { id: assignment.id } });
    await recordAudit(
      { actorId: principal.userId, action: 'user.role.revoke', targetType: 'user', targetId: id, before: { role: role?.name ?? roleId }, ip },
      tx,
    );
    return { userId: id, roleId, revoked: true };
  });
}

export async function listUserRoles(principal, id) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, departmentId: true } });
  if (!user) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, user, 'user:read_dept');
  const roles = await prisma.userRole.findMany({
    where: { userId: id },
    select: { role: { select: { id: true, name: true, scopeType: true } }, departmentId: true },
  });
  return roles.map((ur) => ({ ...ur.role, departmentId: ur.departmentId }));
}

/** Roles available for granting, with stable ids and scopes. */
export async function listRoleCatalog() {
  const prisma = getPrisma();
  const rows = await prisma.role.findMany({
    orderBy: [{ name: 'asc' }],
    select: { id: true, name: true, scopeType: true, description: true },
  });
  // Role scope is defined by ROLE_DEFINITIONS, not legacy DB rows.
  return rows.map((role) => ({
    ...role,
    scopeType: ROLE_DEFINITIONS[role.name]?.scope ?? role.scopeType,
  }));
}

/** The caller's own event assignments with event summaries. */
export function listMyAssignments(userId) {
  return listMyAssignmentsForUser(userId);
}

/**
 * Issue an admin-generated password-reset token (D-3 workaround).
 *
 * No email/SMS provider is configured, so an authorized administrator generates
 * a single-use token (valid for 1 hour) and delivers it out of band. The raw
 * token is returned exactly once; only its hash is stored.
 */
export async function createPasswordReset(principal, id, { ip } = {}) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({ where: { id }, select: PUBLIC_SELECT });
  if (!user) throw new NotFoundError('User not found');
  assertCanAccessUser(principal, user, 'user:update');
  assertCanManageHigherRole(principal, user);

  const token = generateOpaqueToken(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  return prisma.$transaction(async (tx) => {
    // Invalidate any earlier unused tokens for this user.
    await tx.passwordResetToken.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.passwordResetToken.create({ data: { userId: id, tokenHash, expiresAt } });
    await recordAudit(
      { actorId: principal.userId, action: 'user.password_reset.issue', targetType: 'user', targetId: id, after: { expiresAt }, ip },
      tx,
    );
    return { userId: id, token, expiresAt };
  });
}

// Placeholder for the provisioning policy decision (D-1). Exposed so the route
// can return a clear 501 rather than silently inventing a policy.
export function provisioningPolicyPending() {
  throw new FeatureUnavailableError(
    'Self-registration is disabled: account provisioning policy is pending approval (D-1)',
  );
}
