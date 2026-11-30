import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError } from '../../utils/app-error.js';
import { hasPermission } from '../../utils/permissions.js';
import {
  ASSIGNMENT_GRANTS,
  COMMITTEE_ROLE_GRANTS,
  ROLE_DEFINITIONS,
} from './permissions.constants.js';

/**
 * Resolve a user's effective authorization into a principal context:
 *
 *   {
 *     userId, isSuperAdmin, globalPermissions: Set,
 *     departmentPermissions: Map<departmentId, Set>,
 *     eventPermissions: Map<eventId, Set>,
 *     committeeEventIds: Set<eventId>,
 *     assignmentsByEvent: Map<eventId, Set<assignmentType>>,
 *     departmentId
 *   }
 *
 * Grants come from three sources (ROLE-PERMISSIONS.md §2): role grants,
 * event assignments, and committee membership. Role-name checks never happen
 * downstream — everything is reduced to permission keys + scope maps here.
 */
export async function resolvePrincipal(userId) {
  const prisma = getPrisma();

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      departmentId: true,
      userRoles: { select: { role: { select: { name: true } }, departmentId: true } },
      assignments: { select: { eventId: true, assignmentType: true, permissionsOverride: true } },
      committeeMemberships: {
        select: {
          roleInCommittee: true,
          committee: { select: { eventId: true } },
        },
      },
    },
  });

  if (!user) {
    throw new ForbiddenError();
  }

  const globalPermissions = new Set();
  const departmentPermissions = new Map();
  const eventPermissions = new Map();
  const assignmentsByEvent = new Map();
  const committeeEventIds = new Set();
  let isSuperAdmin = false;

  const addTo = (map, key, keys) => {
    if (!map.has(key)) map.set(key, new Set());
    const set = map.get(key);
    for (const k of keys) set.add(k);
  };

  for (const ur of user.userRoles) {
    const roleName = ur.role.name;
    const def = ROLE_DEFINITIONS[roleName];
    if (!def) continue;

    if (roleName === 'SUPER_ADMIN') {
      isSuperAdmin = true;
    }

    if (def.scope === 'GLOBAL') {
      for (const p of def.permissions) globalPermissions.add(p);
    } else if (def.scope === 'DEPARTMENT') {
      // A department-scoped role must be bound to a department. `ur.departmentId`
      // may be null on legacy rows; fall back to the user's own department.
      const deptId = ur.departmentId ?? user.departmentId;
      if (deptId) addTo(departmentPermissions, deptId, def.permissions);
    } else if (def.scope === 'SELF') {
      // Self-scoped permissions are only ever evaluated against the caller's own
      // records, so they are safe to treat as global here; scope checks enforce
      // ownership at the object level.
      for (const p of def.permissions) globalPermissions.add(p);
    }
    // EVENT-scoped roles grant nothing by role alone.
  }

  for (const assignment of user.assignments) {
    if (!assignmentsByEvent.has(assignment.eventId)) assignmentsByEvent.set(assignment.eventId, new Set());
    assignmentsByEvent.get(assignment.eventId).add(assignment.assignmentType);

    const granted = ASSIGNMENT_GRANTS[assignment.assignmentType] ?? [];
    addTo(eventPermissions, assignment.eventId, granted);

    if (Array.isArray(assignment.permissionsOverride)) {
      addTo(eventPermissions, assignment.eventId, assignment.permissionsOverride);
    }
  }

  for (const membership of user.committeeMemberships) {
    const eventId = membership.committee.eventId;
    committeeEventIds.add(eventId);
    const granted = COMMITTEE_ROLE_GRANTS[membership.roleInCommittee] ?? COMMITTEE_ROLE_GRANTS.MEMBER;
    addTo(eventPermissions, eventId, granted);
  }

  return {
    userId: user.id,
    departmentId: user.departmentId,
    isSuperAdmin,
    globalPermissions,
    departmentPermissions,
    eventPermissions,
    committeeEventIds,
    assignmentsByEvent,
  };
}

/** Flatten a principal's grants into a single list (for /auth/me and debugging). */
export function flattenPermissions(principal) {
  const all = new Set(principal.globalPermissions);
  for (const set of principal.departmentPermissions.values()) for (const p of set) all.add(p);
  for (const set of principal.eventPermissions.values()) for (const p of set) all.add(p);
  return [...all].sort();
}

/**
 * Core check. Deny by default: returns false unless a grant at an applicable
 * scope satisfies every required key.
 *
 * @param {object} principal from resolvePrincipal()
 * @param {string|string[]} required permission key(s)
 * @param {{ mode?: 'all'|'any', departmentId?: string, eventId?: string }} [scope]
 */
export function can(principal, required, { mode = 'all', departmentId, eventId } = {}) {
  if (!principal) return false;

  const requiredList = Array.isArray(required) ? required : [required];
  const matches = (granted) =>
    mode === 'any'
      ? requiredList.some((key) => hasPermission(granted, key))
      : hasPermission(granted, requiredList);

  if (principal.isSuperAdmin) return true;
  if (matches(principal.globalPermissions)) return true;

  if (departmentId && principal.departmentPermissions.has(departmentId)) {
    if (matches(principal.departmentPermissions.get(departmentId))) return true;
  }

  if (eventId && principal.eventPermissions.has(eventId)) {
    if (matches(principal.eventPermissions.get(eventId))) return true;
  }

  return false;
}

/**
 * True when the principal holds the required key at ANY scope. Used by list
 * endpoints and by routes where the service performs the object-level check.
 *
 * @param {object} principal
 * @param {string|string[]} required
 * @param {{ mode?: 'all'|'any', globalOnly?: boolean }} [options]
 */
export function canAtAnyScope(principal, required, { mode = 'all', globalOnly = false } = {}) {
  if (!principal) return false;
  if (principal.isSuperAdmin) return true;

  const requiredList = Array.isArray(required) ? required : [required];
  const matches = (granted) =>
    mode === 'any'
      ? requiredList.some((key) => hasPermission(granted, key))
      : hasPermission(granted, requiredList);

  if (matches(principal.globalPermissions)) return true;
  if (globalOnly) return false;

  for (const granted of principal.departmentPermissions.values()) if (matches(granted)) return true;
  for (const granted of principal.eventPermissions.values()) if (matches(granted)) return true;
  return false;
}

/**
 * List the department ids a department role is bound to for a key.
 * Used by list endpoints to constrain queries to in-scope departments.
 */
export function departmentIdsFor(principal, required) {
  if (principal?.isSuperAdmin) return null; // null = unrestricted
  const ids = [];
  for (const [deptId, granted] of principal.departmentPermissions.entries()) {
    if (hasPermission(granted, required)) ids.push(deptId);
  }
  return ids;
}

/** List event ids where the principal holds a key (assignment/committee scope). */
export function eventIdsFor(principal, required) {
  if (principal?.isSuperAdmin) return null;
  const ids = [];
  for (const [eventId, granted] of principal.eventPermissions.entries()) {
    if (hasPermission(granted, required)) ids.push(eventId);
  }
  return ids;
}
