import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { hasPermission } from '../../utils/permissions.js';
import {
  ASSIGNMENT_GRANTS,
  COMMITTEE_ROLE_GRANTS,
  EVENT_MANAGEMENT_KEYS,
  PERMISSION_KEYS,
  ROLE_DEFINITIONS,
  SELF_SERVICE_PERMISSIONS,
} from './permissions.constants.js';

const SELF_SERVICE_KEYS = new Set(SELF_SERVICE_PERMISSIONS);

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
      assignments: {
        select: {
          eventId: true,
          assignmentType: true,
          permissionsOverride: true,
          customRole: { select: { permissions: true } },
        },
      },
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
      // Self-service keys carried by a department role still apply to the
      // caller's own records everywhere (e.g. faculty registering for another
      // department's event), so keep those in globalPermissions.
      const deptId = ur.departmentId ?? user.departmentId;
      const deptKeys = [];
      for (const p of def.permissions) {
        if (SELF_SERVICE_KEYS.has(p)) globalPermissions.add(p);
        else deptKeys.push(p);
      }
      if (deptId) addTo(departmentPermissions, deptId, deptKeys);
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
    if (assignment.assignmentType) {
      assignmentsByEvent.get(assignment.eventId).add(assignment.assignmentType);
    }

    const granted = assignment.assignmentType
      ? (ASSIGNMENT_GRANTS[assignment.assignmentType] ?? [])
      : [];
    addTo(eventPermissions, assignment.eventId, granted);

    // Custom roles carry their own permission set, scoped to this event only.
    if (Array.isArray(assignment.customRole?.permissions)) {
      addTo(eventPermissions, assignment.eventId, assignment.customRole.permissions);
    }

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

  // Registration is outside the Admin *role*: it carries no registration keys
  // by role, and strip them defensively from role-derived scopes. Explicit
  // event assignments (e.g. EVENT_ORGANIZER on a central event the Admin
  // created, or REGISTRATION_MANAGER) remain event-scoped grants, so the Admin
  // manages registrations only for that specific event.
  const hasAdminRole = user.userRoles.some((ur) => ur.role.name === 'ADMIN');
  if (hasAdminRole && !isSuperAdmin) {
    const stripRegistration = (set) => {
      for (const key of [...set]) {
        if (key.startsWith('registration:') || key === '*') set.delete(key);
      }
    };
    stripRegistration(globalPermissions);
    for (const set of departmentPermissions.values()) stripRegistration(set);
  }

  return {
    userId: user.id,
    departmentId: user.departmentId,
    isSuperAdmin,
    isAdmin: hasAdminRole,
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
 * Scoped grants for clients that need per-event/department UI gating.
 *
 * A Super Admin gets the event-management keys only for the events they created
 * (`ownEventIds`); on every other event they review.
 */
export function scopedPermissions(principal, { ownEventIds = [] } = {}) {
  if (principal.isSuperAdmin) {
    const scopes = scopedPermissions({ ...principal, isSuperAdmin: false });
    return {
      ...scopes,
      global: PERMISSION_KEYS.filter((key) => !EVENT_MANAGEMENT_KEYS.includes(key)).sort(),
      events: { ...scopes.events, ...Object.fromEntries(ownEventIds.map((id) => [id, ['*']])) },
    };
  }
  return {
    global: [...principal.globalPermissions].sort(),
    departments: Object.fromEntries(
      [...principal.departmentPermissions.entries()].map(([id, set]) => [id, [...set].sort()]),
    ),
    events: Object.fromEntries(
      [...principal.eventPermissions.entries()].map(([id, set]) => [id, [...set].sort()]),
    ),
  };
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

/**
 * Classify a user for participation rules (student vs faculty vs faculty staff).
 * This is a classification helper, never an authorization gate.
 */
export async function resolveUserKind(userId) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { userRoles: { select: { role: { select: { name: true } } } } },
  });
  const roles = new Set((user?.userRoles ?? []).map((ur) => ur.role.name));
  return {
    roles,
    isStudent: roles.has('STUDENT'),
    isFaculty: roles.has('FACULTY') || roles.has('ORGANIZER'),
    isFacultyStaff: roles.has('FACULTY_STAFF'),
    isGuest: roles.has('GUEST'),
    isAdmin: roles.has('ADMIN'),
    isSuperAdmin: roles.has('SUPER_ADMIN'),
  };
}

/**
 * Object-level event permission check (the prompt's `requireEventPermission`).
 *
 * Accepts a grant at event scope or at the event's department scope, so an HOD
 * or department admin can perform the action without an explicit assignment.
 * Deny by default. Throws 403 when the caller has no applicable grant.
 *
 * Call this from services after loading the event; never trust the URL event id.
 */
export async function assertEventPermission(principal, eventId, required, { mode = 'all', departmentId } = {}) {
  if (!principal) throw new ForbiddenError();
  if (principal.isSuperAdmin) return;

  let deptId = departmentId;
  if (deptId === undefined) {
    const prisma = getPrisma();
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { departmentId: true },
    });
    if (!event) throw new NotFoundError('Event not found');
    deptId = event.departmentId;
  }

  if (can(principal, required, { mode, eventId, departmentId: deptId })) return;
  throw new ForbiddenError('You do not have permission for this event');
}
