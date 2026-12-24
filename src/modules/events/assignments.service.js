import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { ASSIGNMENT_GRANTS } from '../access-control/permissions.constants.js';
import { can } from '../access-control/access-control.service.js';
import { notifyEventAssignment } from '../notifications/notifications.service.js';
import { EDITABLE_STATUSES } from './events.constants.js';

// Approval/publishing authority belongs to role holders, never to a delegated
// custom event role or per-assignment permission override.
const NON_DELEGABLE_PERMISSIONS = new Set([
  'event:hod_approve',
  'event:hod_reject',
  'event:approve',
  'event:reject',
  'event:publish',
]);

function assertEventMutable(event) {
  if (!EDITABLE_STATUSES.includes(event.status)) {
    throw new ConflictError(
      `Cannot manage staff for an event in ${event.status} status`,
      'invalid_transition',
    );
  }
}

/**
 * Event staff assignments.
 *
 * This is the ONLY place `event_assignments` rows are created, and it is what
 * makes the operational model reachable: `resolvePrincipal` derives every
 * event-scoped permission from these rows. An assignment grants its permissions
 * for THIS event only.
 *
 * A role source is exactly one of:
 *   - a catalog `assignmentType` (ASSIGNMENT_GRANTS), or
 *   - a per-event `EventCustomRole` with its own permission set.
 * An optional `permissions` list is stored as `permissionsOverride`.
 */

const ASSIGNMENT_SELECT = {
  id: true,
  eventId: true,
  userId: true,
  assignmentType: true,
  customRoleId: true,
  permissionsOverride: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: {
      id: true,
      fullName: true,
      email: true,
      studentId: true,
      employeeId: true,
      phone: true,
      department: { select: { id: true, name: true, code: true } },
    },
  },
  customRole: { select: { id: true, name: true, permissions: true } },
};

export function effectivePermissions(assignment) {
  const granted = new Set();
  if (assignment.assignmentType) {
    for (const key of ASSIGNMENT_GRANTS[assignment.assignmentType] ?? []) granted.add(key);
  }
  if (Array.isArray(assignment.customRole?.permissions)) {
    for (const key of assignment.customRole.permissions) granted.add(key);
  }
  if (Array.isArray(assignment.permissionsOverride)) {
    for (const key of assignment.permissionsOverride) granted.add(key);
  }
  return [...granted].sort();
}

function toResponse(assignment) {
  return { ...assignment, effectivePermissions: effectivePermissions(assignment) };
}

/** Load the event and assert the caller may manage its staff. */
async function loadEventForAssignment(prisma, principal, eventId) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, departmentId: true, status: true, title: true, createdById: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  assertCanAssign(principal, event);
  return event;
}

/**
 * Chain of command:
 *   manager  — event organizer / HOD / Admin / Super Admin (all roles)
 *   volunteer — Volunteer Coordinator (only the VOLUNTEER role)
 */
function assignmentAuthority(principal, event) {
  if (principal.isSuperAdmin) return 'manager';
  if (principal.globalPermissions.has('event:assign_staff') || principal.globalPermissions.has('*')) {
    return 'manager';
  }

  // Department scope: a department admin / faculty holds event:assign_staff at dept level.
  const dept = principal.departmentPermissions.get(event.departmentId);
  if (dept && (dept.has('event:assign_staff') || dept.has('*'))) return 'manager';

  // Event scope: an assigned organizer may manage staff for their own event.
  const ev = principal.eventPermissions.get(event.id);
  if (ev && (ev.has('event:assign_staff') || ev.has('*'))) return 'manager';

  // Volunteer Coordinators manage only the volunteer team for this event.
  if (ev && ev.has('volunteer:manage')) return 'volunteer';
  if (dept && dept.has('volunteer:manage')) return 'volunteer';
  if (principal.globalPermissions.has('volunteer:manage')) return 'volunteer';

  return null;
}

function assertCanAssign(principal, event) {
  const authority = assignmentAuthority(principal, event);
  if (!authority) throw new ForbiddenError('You cannot manage staff for this event');
  return authority;
}

function assertVolunteerScope(authority, assignmentType, customRoleId, permissions) {
  if (authority !== 'volunteer') return;
  const volunteerOnly =
    assignmentType === 'VOLUNTEER' && !customRoleId && !(permissions?.length ?? 0);
  if (!volunteerOnly) {
    throw new ForbiddenError(
      'Volunteer coordinators can only assign or remove volunteers',
      'permission_escalation',
    );
  }
}

function assignmentRoleLabel(assignment) {
  if (assignment.customRole?.name) return assignment.customRole.name;
  return assignment.assignmentType ?? 'Event role';
}

/**
 * Prevent privilege escalation: a non-Super-Admin may only grant permissions
 * they themselves hold for this event/department — except that a staff manager
 * may delegate a predefined catalog role to *another* user (e.g. assigning a
 * PAYMENT_VERIFIER so payment review stays separated from the organizer).
 * Self-assignment and custom permission overrides remain checked.
 */
function assertCanGrantPermissions(principal, event, permissions, { delegatedCatalog = false } = {}) {
  if (!permissions?.length) return;

  for (const key of permissions) {
    if (NON_DELEGABLE_PERMISSIONS.has(key)) {
      throw new ForbiddenError(
        `The "${key}" permission cannot be delegated through an event role`,
        'permission_escalation',
      );
    }
  }

  if (principal.isSuperAdmin) return;
  if (delegatedCatalog) return;

  // Assignment bundles use the event-level read key; a department-scoped
  // role holds the matching `_dept` key, which is equivalent for granting.
  const departmentEquivalents = {
    'event:read_assigned': 'event:read_dept',
    'registration:read_assigned': 'registration:read_dept',
  };

  for (const key of permissions) {
    // Admin cannot hold registration permissions itself, but it must be able
    // to delegate registration duties (e.g. REGISTRATION_MANAGER) to event staff.
    if (principal.isAdmin && key.startsWith('registration:')) continue;

    const allowed =
      can(principal, key, { eventId: event.id, departmentId: event.departmentId }) ||
      (departmentEquivalents[key] &&
        can(principal, departmentEquivalents[key], { departmentId: event.departmentId }));
    if (!allowed) {
      throw new ForbiddenError(`You cannot grant the "${key}" permission`, 'permission_escalation');
    }
  }
}

async function loadCustomRole(prisma, eventId, customRoleId) {
  const role = await prisma.eventCustomRole.findFirst({
    where: { id: customRoleId, eventId },
    select: { id: true, name: true, permissions: true },
  });
  if (!role) throw new NotFoundError('Custom role not found');
  return role;
}

function writeAssignmentHistory(client, entry) {
  return client.eventAssignmentHistory.create({
    data: {
      eventId: entry.eventId,
      userId: entry.userId,
      assignmentType: entry.assignmentType ?? null,
      customRoleId: entry.customRoleId ?? null,
      action: entry.action,
      actorId: entry.actorId ?? null,
      permissionsSnapshot: entry.permissionsSnapshot ?? null,
    },
  });
}

export async function listAssignments(principal, eventId) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  const authority = assertCanAssign(principal, event);

  const rows = await prisma.eventAssignment.findMany({
    where: {
      eventId,
      ...(authority === 'volunteer'
        ? { assignmentType: 'VOLUNTEER', customRoleId: null }
        : {}),
    },
    orderBy: [{ assignmentType: 'asc' }, { createdAt: 'asc' }],
    select: ASSIGNMENT_SELECT,
  });
  return rows.map(toResponse);
}

export async function createAssignment(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  assertEventMutable(event);
  const authority = assertCanAssign(principal, event);

  const hasType = input.assignmentType !== undefined;
  const hasCustom = input.customRoleId !== undefined;
  if (hasType === hasCustom) {
    throw new ConflictError(
      'Provide exactly one of assignmentType or customRoleId',
      'invalid_assignment_role',
    );
  }

  assertVolunteerScope(
    authority,
    input.assignmentType,
    input.customRoleId,
    input.permissions,
  );
  if (authority === 'volunteer' && input.userId === principal.userId) {
    throw new ForbiddenError(
      'Volunteer coordinators cannot assign themselves',
      'permission_escalation',
    );
  }

  // The assignee must exist and be an active account.
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, fullName: true, status: true },
  });
  if (!user) throw new NotFoundError('User not found');
  if (user.status !== 'ACTIVE') {
    throw new ConflictError('Cannot assign staff duties to an inactive account', 'user_inactive');
  }

  if (hasType && !Object.prototype.hasOwnProperty.call(ASSIGNMENT_GRANTS, input.assignmentType)) {
    throw new ConflictError(`Unknown assignment type: ${input.assignmentType}`, 'invalid_assignment_type');
  }
  const customRole = input.customRoleId ? await loadCustomRole(prisma, eventId, input.customRoleId) : null;

  const catalogGrants = hasType ? ASSIGNMENT_GRANTS[input.assignmentType] : [];
  const extraGrants = [...(customRole?.permissions ?? []), ...(input.permissions ?? [])];
  assertCanGrantPermissions(principal, event, catalogGrants, {
    delegatedCatalog: hasType && !input.customRoleId && input.userId !== principal.userId,
  });
  assertCanGrantPermissions(principal, event, extraGrants);

  if (input.customRoleId) {
    const duplicate = await prisma.eventAssignment.findFirst({
      where: { eventId, userId: input.userId, customRoleId: input.customRoleId },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError('That user already holds this custom role on the event', 'assignment_exists');
    }
  }

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const assignment = await tx.eventAssignment.create({
        data: {
          eventId,
          userId: input.userId,
          assignmentType: input.assignmentType ?? null,
          customRoleId: input.customRoleId ?? null,
          permissionsOverride: input.permissions ?? null,
          assignedById: principal.userId,
        },
        select: ASSIGNMENT_SELECT,
      });

      await writeAssignmentHistory(tx, {
        eventId,
        userId: input.userId,
        assignmentType: assignment.assignmentType,
        customRoleId: assignment.customRoleId,
        action: 'ASSIGNED',
        actorId: principal.userId,
        permissionsSnapshot: effectivePermissions(assignment),
      });

      await recordAudit(
        {
          actorId: principal.userId,
          action: 'event.staff.assign',
          targetType: 'event',
          targetId: eventId,
          after: {
            assignmentId: assignment.id,
            userId: input.userId,
            assignmentType: assignment.assignmentType,
            customRoleId: assignment.customRoleId,
          },
          ip,
        },
        tx,
      );

      return toResponse(assignment);
    });
  } catch (err) {
    // @@unique([eventId, userId, assignmentType])
    if (err?.code === 'P2002') {
      throw new ConflictError('That user already holds this assignment on the event', 'assignment_exists');
    }
    throw err;
  }

  // Notify AFTER commit (fire-and-forget); assignment correctness never depends on it.
  if (user.id !== principal.userId) {
    notifyEventAssignment(user.id, {
      eventId,
      eventTitle: event.title,
      roleLabel: assignmentRoleLabel(created),
    }).catch(() => {});
  }
  return created;
}

export async function updateAssignment(principal, eventId, assignmentId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  assertEventMutable(event);
  const authority = assertCanAssign(principal, event);
  if (authority !== 'manager') {
    throw new ForbiddenError(
      'Volunteer coordinators cannot change role definitions',
      'permission_escalation',
    );
  }

  const current = await prisma.eventAssignment.findFirst({
    where: { id: assignmentId, eventId },
    select: {
      id: true,
      userId: true,
      assignmentType: true,
      customRoleId: true,
      permissionsOverride: true,
    },
  });
  if (!current) throw new NotFoundError('Assignment not found');

  const next = {
    assignmentType: current.assignmentType,
    customRoleId: current.customRoleId,
    permissionsOverride: current.permissionsOverride,
  };

  if (input.assignmentType !== undefined && input.customRoleId !== undefined && input.customRoleId !== null) {
    throw new ConflictError('Provide exactly one of assignmentType or customRoleId', 'invalid_assignment_role');
  }

  if (input.customRoleId !== undefined) {
    if (input.customRoleId === null) {
      // Clearing a custom role requires a catalog type in the same request.
      if (input.assignmentType === undefined) {
        throw new ConflictError('Provide assignmentType when clearing customRoleId', 'invalid_assignment_role');
      }
    } else {
      await loadCustomRole(prisma, eventId, input.customRoleId);
      next.customRoleId = input.customRoleId;
      next.assignmentType = null;
    }
  }

  if (input.assignmentType !== undefined) {
    if (!Object.prototype.hasOwnProperty.call(ASSIGNMENT_GRANTS, input.assignmentType)) {
      throw new ConflictError(`Unknown assignment type: ${input.assignmentType}`, 'invalid_assignment_type');
    }
    next.assignmentType = input.assignmentType;
    next.customRoleId = null;
  }

  if (input.permissions !== undefined) {
    next.permissionsOverride = input.permissions ?? null;
  }

  if (!next.assignmentType && !next.customRoleId) {
    throw new ConflictError('An assignment needs a role', 'invalid_assignment_role');
  }

  const customRole = next.customRoleId
    ? await loadCustomRole(prisma, eventId, next.customRoleId)
    : null;
  const catalogGrants = next.assignmentType ? ASSIGNMENT_GRANTS[next.assignmentType] : [];
  const extraGrants = [...(customRole?.permissions ?? []), ...(next.permissionsOverride ?? [])];
  assertCanGrantPermissions(principal, event, catalogGrants, {
    delegatedCatalog: Boolean(next.assignmentType) && !next.customRoleId && current.userId !== principal.userId,
  });
  assertCanGrantPermissions(principal, event, extraGrants);

  // Duplicate guard for the new role source (excluding this row).
  if (next.customRoleId) {
    const duplicate = await prisma.eventAssignment.findFirst({
      where: {
        eventId,
        userId: current.userId,
        customRoleId: next.customRoleId,
        id: { not: assignmentId },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError('That user already holds this custom role on the event', 'assignment_exists');
    }
  } else if (next.assignmentType) {
    const duplicate = await prisma.eventAssignment.findFirst({
      where: {
        eventId,
        userId: current.userId,
        assignmentType: next.assignmentType,
        id: { not: assignmentId },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError('That user already holds this assignment on the event', 'assignment_exists');
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const assignment = await tx.eventAssignment.update({
      where: { id: assignmentId },
      data: next,
      select: ASSIGNMENT_SELECT,
    });

    await writeAssignmentHistory(tx, {
      eventId,
      userId: current.userId,
      assignmentType: assignment.assignmentType,
      customRoleId: assignment.customRoleId,
      action: 'UPDATED',
      actorId: principal.userId,
      permissionsSnapshot: effectivePermissions(assignment),
    });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.staff.update',
        targetType: 'event',
        targetId: eventId,
        before: {
          assignmentId,
          assignmentType: current.assignmentType,
          customRoleId: current.customRoleId,
          permissions: current.permissionsOverride,
        },
        after: {
          assignmentType: assignment.assignmentType,
          customRoleId: assignment.customRoleId,
          permissions: assignment.permissionsOverride,
        },
        ip,
      },
      tx,
    );

    return toResponse(assignment);
  });

  if (current.userId !== principal.userId) {
    notifyEventAssignment(current.userId, {
      eventId,
      eventTitle: event.title,
      roleLabel: assignmentRoleLabel(updated),
      action: 'UPDATED',
    }).catch(() => {});
  }
  return updated;
}

export async function removeAssignment(principal, eventId, assignmentId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  // Revocation must stay available after an event ends/cancels/archives, so
  // stale access can always be removed even though new assignments are locked.
  const authority = assertCanAssign(principal, event);

  const assignment = await prisma.eventAssignment.findFirst({
    where: { id: assignmentId, eventId },
    select: {
      id: true,
      userId: true,
      assignmentType: true,
      customRoleId: true,
      permissionsOverride: true,
      customRole: { select: { id: true, name: true } },
    },
  });
  if (!assignment) throw new NotFoundError('Assignment not found');
  assertVolunteerScope(authority, assignment.assignmentType, assignment.customRoleId);

  const roleLabel = assignmentRoleLabel(assignment);

  await prisma.$transaction(async (tx) => {
    await writeAssignmentHistory(tx, {
      eventId,
      userId: assignment.userId,
      assignmentType: assignment.assignmentType,
      customRoleId: assignment.customRoleId,
      action: 'REVOKED',
      actorId: principal.userId,
      permissionsSnapshot: effectivePermissions(assignment),
    });

    await tx.eventAssignment.delete({ where: { id: assignmentId } });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.staff.remove',
        targetType: 'event',
        targetId: eventId,
        before: {
          assignmentId,
          userId: assignment.userId,
          assignmentType: assignment.assignmentType,
          customRoleId: assignment.customRoleId,
        },
        ip,
      },
      tx,
    );
  });

  if (assignment.userId !== principal.userId) {
    notifyEventAssignment(assignment.userId, {
      eventId,
      eventTitle: event.title,
      roleLabel,
      action: 'REMOVED',
    }).catch(() => {});
  }
}

export async function listMyAssignmentsForUser(userId) {
  const prisma = getPrisma();
  const rows = await prisma.eventAssignment.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }],
    select: {
      ...ASSIGNMENT_SELECT,
      event: {
        select: {
          id: true,
          title: true,
          status: true,
          startAt: true,
          endAt: true,
          venue: true,
          visibility: true,
          category: { select: { id: true, name: true, slug: true } },
          department: { select: { id: true, name: true, code: true } },
        },
      },
    },
  });

  // The Admin role has no account-level registration capability. An explicit
  // event assignment still supplies event-scoped rights, so the assignment's
  // effective permissions are returned exactly as resolved by the backend.
  return rows.map(toResponse);
}

export async function listAssignmentHistory(principal, eventId, query) {
  const prisma = getPrisma();
  await loadEventForAssignment(prisma, principal, eventId);

  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId };
  const [total, rows] = await prisma.$transaction([
    prisma.eventAssignmentHistory.count({ where }),
    prisma.eventAssignmentHistory.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        userId: true,
        assignmentType: true,
        customRoleId: true,
        action: true,
        permissionsSnapshot: true,
        createdAt: true,
        user: { select: { id: true, fullName: true, email: true } },
        actor: { select: { id: true, fullName: true } },
      },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

/**
 * Search ACTIVE university users to assign to this event. Deliberately separate
 * from GET /users: an event organizer needs a directory scoped to events they
 * manage, not department-wide user administration.
 */
export async function listAssignableUsers(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  // A volunteer coordinator may be a student. They can find people to assign, but
  // must not be able to read (or guess, by searching) everyone's contact details.
  const canSeeContacts = assignmentAuthority(principal, event) === 'manager';

  const { page, limit, skip, take } = getPagination(query);

  const where = { status: 'ACTIVE' };
  if (query.departmentId) where.departmentId = query.departmentId;
  if (query.q) {
    where.OR = [
      { fullName: { contains: query.q, mode: 'insensitive' } },
      { studentId: { contains: query.q, mode: 'insensitive' } },
      { employeeId: { contains: query.q, mode: 'insensitive' } },
      ...(canSeeContacts
        ? [
            { email: { contains: query.q, mode: 'insensitive' } },
            { phone: { contains: query.q, mode: 'insensitive' } },
          ]
        : []),
    ];
  }
  if (query.role) {
    const names =
      query.role === 'FACULTY'
        ? ['FACULTY', 'ORGANIZER', 'DEPT_ADMIN']
        : [query.role];
    where.userRoles = { some: { role: { name: { in: names } } } };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: [{ fullName: 'asc' }],
      skip,
      take,
      select: {
        id: true,
        fullName: true,
        email: true,
        studentId: true,
        employeeId: true,
        phone: true,
        department: { select: { id: true, name: true, code: true } },
        userRoles: { select: { role: { select: { name: true } } } },
      },
    }),
  ]);

  return {
    data: rows.map((user) => ({
      id: user.id,
      fullName: user.fullName,
      email: canSeeContacts ? user.email : null,
      studentId: user.studentId,
      employeeId: user.employeeId,
      phone: canSeeContacts ? user.phone : null,
      department: user.department,
      roles: user.userRoles.map((ur) => ur.role.name),
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}

// ---------------------------------------------------------------------------
// Per-event custom roles
// ---------------------------------------------------------------------------

export async function listCustomRoles(principal, eventId) {
  const prisma = getPrisma();
  await loadEventForAssignment(prisma, principal, eventId);
  return prisma.eventCustomRole.findMany({
    where: { eventId },
    orderBy: [{ name: 'asc' }],
    select: {
      id: true,
      eventId: true,
      name: true,
      description: true,
      permissions: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function createCustomRole(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  assertEventMutable(event);
  assertCanGrantPermissions(principal, event, input.permissions);

  try {
    return await prisma.$transaction(async (tx) => {
      const role = await tx.eventCustomRole.create({
        data: {
          eventId,
          name: input.name,
          description: input.description ?? null,
          permissions: input.permissions,
          createdById: principal.userId,
        },
        select: {
          id: true,
          eventId: true,
          name: true,
          description: true,
          permissions: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await recordAudit(
        {
          actorId: principal.userId,
          action: 'event.custom_role.create',
          targetType: 'event',
          targetId: eventId,
          after: { roleId: role.id, name: role.name, permissions: role.permissions },
          ip,
        },
        tx,
      );

      return role;
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('A custom role with that name already exists for this event', 'role_exists');
    }
    throw err;
  }
}

export async function deleteCustomRole(principal, eventId, roleId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAssignment(prisma, principal, eventId);
  assertEventMutable(event);

  const role = await prisma.eventCustomRole.findFirst({
    where: { id: roleId, eventId },
    select: { id: true, name: true },
  });
  if (!role) throw new NotFoundError('Custom role not found');

  const inUse = await prisma.eventAssignment.count({ where: { customRoleId: roleId } });
  if (inUse > 0) {
    throw new ConflictError('This role is still assigned to staff members', 'role_in_use');
  }

  await prisma.$transaction(async (tx) => {
    await tx.eventCustomRole.delete({ where: { id: roleId } });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.custom_role.delete',
        targetType: 'event',
        targetId: eventId,
        before: { roleId, name: role.name },
        ip,
      },
      tx,
    );
  });
}
