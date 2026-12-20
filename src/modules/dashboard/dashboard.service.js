import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { departmentIdsFor, eventIdsFor } from '../access-control/access-control.service.js';

/**
 * Role-aware dashboard analytics (PROJECT_CONTEXT §5.17).
 *
 * Dashboard numbers are always derived from rows the caller may already read:
 *   - Super Admin            → institution-wide
 *   - Department Admin       → their department(s)
 *   - Organizer / staff      → events they are assigned to
 *
 * Nothing here widens visibility; an out-of-scope department is a 404.
 */

const REGISTRATION_STATUSES = ['PENDING', 'APPROVED', 'CONFIRMED', 'REJECTED', 'WAITLISTED', 'CANCELLED', 'WITHDRAWN'];
const PAYMENT_STATUSES = ['UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED'];
const EVENT_STATUSES = ['DRAFT', 'SUBMITTED', 'PENDING_HOD_APPROVAL', 'PENDING_SUPER_ADMIN_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED', 'CANCELLED', 'COMPLETED', 'ARCHIVED'];

function zeroed(keys) {
  const out = {};
  for (const key of keys) out[key] = 0;
  return out;
}

function hasDeptGrant(principal, departmentId, keys) {
  const g = principal.departmentPermissions.get(departmentId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

function hasEventGrant(principal, eventId, keys) {
  const g = principal.eventPermissions.get(eventId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

/** The event-owning scope a caller may aggregate over. */
function resolveScope(principal) {
  if (principal.isSuperAdmin) {
    return { kind: 'INSTITUTION', eventWhere: {}, departmentIds: null, canSeeAmounts: true };
  }

  // University-wide event administration (ADMIN): aggregate across every
  // department without exposing financial totals unless separately granted.
  if (principal.globalPermissions.has('report:read_any') || principal.globalPermissions.has('event:read_any')) {
    return { kind: 'INSTITUTION', eventWhere: {}, departmentIds: null, canSeeAmounts: false };
  }

  // Department-level oversight (Dept Admin).
  const deptIds = departmentIdsFor(principal, 'report:read_dept');
  // Event-level oversight (Organizer / staff assignments).
  const assignedEventIds = eventIdsFor(principal, 'report:read_assigned') ?? [];
  const otherAssigned = eventIdsFor(principal, 'event:read_assigned') ?? [];
  for (const id of otherAssigned) if (!assignedEventIds.includes(id)) assignedEventIds.push(id);

  if (deptIds.length > 0) {
    return {
      kind: 'DEPARTMENTS',
      eventWhere: { departmentId: { in: deptIds } },
      departmentIds: deptIds,
      assignedEventIds,
      canSeeAmounts: hasAnyDeptKey(principal, deptIds, ['payment:read_assigned', 'payment:configure']),
    };
  }

  if (assignedEventIds.length > 0) {
    return {
      kind: 'EVENTS',
      eventWhere: { id: { in: assignedEventIds } },
      departmentIds: [],
      assignedEventIds,
      canSeeAmounts: assignedEventIds.some((id) => hasEventGrant(principal, id, ['payment:read_assigned', 'payment:configure'])),
    };
  }

  // Self-service users get an empty overview rather than an error — the
  // dashboard landing page still needs to render for students.
  return { kind: 'NONE', eventWhere: { id: { in: [] } }, departmentIds: [], assignedEventIds: [], canSeeAmounts: false };
}

function hasAnyDeptKey(principal, deptIds, keys) {
  return deptIds.some((id) => hasDeptGrant(principal, id, keys));
}

function assertDepartmentAccess(principal, departmentId) {
  if (principal.isSuperAdmin) return;
  if (
    principal.globalPermissions.has('report:read_any') ||
    principal.globalPermissions.has('event:read_any')
  ) {
    return;
  }
  if (!hasDeptGrant(principal, departmentId, ['report:read_dept', 'report:read_any', 'event:read_dept'])) {
    // 404 so an out-of-scope department is never disclosed (403/404 convention).
    throw new NotFoundError('Department not found');
  }
}

async function aggregate(prisma, eventWhere, { canSeeAmounts }) {
  const [eventGroups, registrationGroups, paymentGroups, attendanceTotal, confirmedTotal] = await Promise.all([
    prisma.event.groupBy({ by: ['status'], where: eventWhere, _count: { _all: true } }),
    prisma.registration.groupBy({ by: ['status'], where: { event: eventWhere }, _count: { _all: true } }),
    prisma.registration.groupBy({ by: ['paymentStatus'], where: { event: eventWhere }, _count: { _all: true } }),
    prisma.attendanceRecord.count({ where: { event: eventWhere } }),
    prisma.registration.count({ where: { event: eventWhere, status: 'CONFIRMED' } }),
  ]);

  const eventsByStatus = zeroed(EVENT_STATUSES);
  let eventsTotal = 0;
  for (const row of eventGroups) {
    eventsByStatus[row.status] = row._count._all;
    eventsTotal += row._count._all;
  }

  const registrationsByStatus = zeroed(REGISTRATION_STATUSES);
  let registrationsTotal = 0;
  for (const row of registrationGroups) {
    registrationsByStatus[row.status] = row._count._all;
    registrationsTotal += row._count._all;
  }

  const paymentsByStatus = zeroed(PAYMENT_STATUSES);
  for (const row of paymentGroups) paymentsByStatus[row.paymentStatus] = row._count._all;

  let verifiedAmount = null;
  if (canSeeAmounts) {
    const sum = await prisma.paymentSubmission.aggregate({
      where: { status: 'VERIFIED', registration: { event: eventWhere } },
      _sum: { amount: true },
    });
    verifiedAmount = sum._sum.amount ? sum._sum.amount.toString() : '0';
  }

  return {
    events: { total: eventsTotal, byStatus: eventsByStatus },
    registrations: { total: registrationsTotal, byStatus: registrationsByStatus },
    payments: { byStatus: paymentsByStatus, verifiedAmount },
    attendance: {
      attended: attendanceTotal,
      confirmedRegistrations: confirmedTotal,
      percentage: confirmedTotal > 0 ? Math.round((attendanceTotal / confirmedTotal) * 1000) / 10 : 0,
    },
  };
}

export async function overview(principal) {
  const prisma = getPrisma();
  const scope = resolveScope(principal);
  const stats = await aggregate(prisma, scope.eventWhere, { canSeeAmounts: scope.canSeeAmounts });

  const now = new Date();
  const upcoming = await prisma.event.findMany({
    where: { ...scope.eventWhere, status: 'PUBLISHED', startAt: { gte: now } },
    orderBy: { startAt: 'asc' },
    take: 5,
    select: {
      id: true,
      title: true,
      status: true,
      startAt: true,
      venue: true,
      venueRef: { select: { id: true, name: true, location: true } },
      capacity: true,
      registeredCount: true,
      category: { select: { name: true } },
      department: { select: { id: true, name: true, code: true } },
    },
  });

  let departments = null;
  if (scope.kind === 'INSTITUTION') {
    const rows = await prisma.department.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true },
    });
    departments = rows;
  } else if (scope.kind === 'DEPARTMENTS') {
    const rows = await prisma.department.findMany({
      where: { id: { in: scope.departmentIds } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true },
    });
    departments = rows;
  }

  return {
    scope: scope.kind,
    ...stats,
    upcomingEvents: upcoming,
    departments,
  };
}

export async function departmentSummary(principal, departmentId) {
  const prisma = getPrisma();
  assertDepartmentAccess(principal, departmentId);

  const department = await prisma.department.findUnique({
    where: { id: departmentId },
    select: { id: true, name: true, code: true, status: true },
  });
  if (!department) throw new NotFoundError('Department not found');

  const eventWhere = { departmentId };
  const canSeeAmounts =
    principal.isSuperAdmin || hasDeptGrant(principal, departmentId, ['payment:read_assigned', 'payment:configure']);

  const stats = await aggregate(prisma, eventWhere, { canSeeAmounts });
  return { department, ...stats };
}

export async function institutionSummary(principal) {
  if (!principal.isSuperAdmin && !principal.globalPermissions.has('report:read_any')) {
    throw new ForbiddenError();
  }

  const prisma = getPrisma();
  const stats = await aggregate(prisma, {}, { canSeeAmounts: true });

  const departments = await prisma.department.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      code: true,
      status: true,
      _count: { select: { events: true, users: true } },
    },
  });

  return {
    ...stats,
    departments: departments.map((d) => ({
      id: d.id,
      name: d.name,
      code: d.code,
      status: d.status,
      events: d._count.events,
      users: d._count.users,
    })),
  };
}
