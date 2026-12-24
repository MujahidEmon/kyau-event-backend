import { getPrisma } from '../../config/prisma.js';
import { NotFoundError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { can } from '../access-control/access-control.service.js';

/**
 * Report access mirrors the normal endpoints: a caller must hold a report or
 * domain grant at event or department scope. Reports never widen visibility —
 * they aggregate the same rows the caller could already read.
 */

function hasEventGrant(principal, eventId, keys) {
  const g = principal.eventPermissions.get(eventId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

function hasDeptGrant(principal, departmentId, keys) {
  const g = principal.departmentPermissions.get(departmentId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

/**
 * Resolve an event the caller may report on, or throw.
 *
 * A participant is NOT allowed to see aggregate reports about other people;
 * this requires a staff-level grant (event/department report or the underlying
 * domain permission).
 */
async function resolveReportableEvent(principal, eventId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, departmentId: true, capacity: true, registeredCount: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  if (principal.isSuperAdmin) return event;
  if (
    principal.globalPermissions.has('report:read_any') ||
    principal.globalPermissions.has('report:read_assigned') ||
    principal.globalPermissions.has('event:read_any') ||
    principal.globalPermissions.has('event:read_dept') ||
    principal.globalPermissions.has('registration:read_dept') ||
    principal.globalPermissions.has('*')
  ) {
    return event;
  }

  const allowed =
    hasEventGrant(principal, eventId, ['report:read_assigned', 'registration:read_assigned', 'event:read_assigned']) ||
    hasDeptGrant(principal, event.departmentId, ['report:read_assigned', 'report:read_dept', 'registration:read_dept', 'event:read_dept']);

  if (!allowed) throw new NotFoundError('Event not found');
  return event;
}

// ---------------------------------------------------------------------------
// 1. Registration counts by status
// ---------------------------------------------------------------------------

export async function registrationSummary(principal, eventId) {
  const prisma = getPrisma();
  const event = await resolveReportableEvent(principal, eventId);

  const grouped = await prisma.registration.groupBy({
    by: ['status'],
    where: { eventId },
    _count: { _all: true },
  });

  const byStatus = {};
  let total = 0;
  for (const row of grouped) {
    byStatus[row.status] = row._count._all;
    total += row._count._all;
  }
  for (const status of ['PENDING', 'APPROVED', 'CONFIRMED', 'REJECTED', 'WAITLISTED', 'CANCELLED', 'WITHDRAWN']) {
    byStatus[status] ??= 0;
  }

  return {
    eventId: event.id,
    eventTitle: event.title,
    capacity: event.capacity,
    registeredCount: event.registeredCount,
    total,
    byStatus,
  };
}

// ---------------------------------------------------------------------------
// 2. Authorized participant list (paginated, approved fields only)
// ---------------------------------------------------------------------------

/** Fields approved for the participant list. No payment data, no proofs. */
export const PARTICIPANT_FIELDS = Object.freeze(['studentName', 'studentId', 'status', 'paymentStatus', 'registeredAt']);

/** `maxLimit` lets the CSV export exceed the page-size cap of the JSON list. */
export async function participantList(principal, eventId, query, { maxLimit, exporting = false } = {}) {
  const prisma = getPrisma();
  const event = await resolveReportableEvent(principal, eventId);
  // The route only knows the caller may export somewhere; it must be this event.
  if (exporting && !can(principal, 'report:export', { eventId, departmentId: event.departmentId })) {
    throw new NotFoundError('Event not found');
  }

  const { page, limit, skip, take } = getPagination(query, { maxLimit });
  const where = { eventId };
  if (query.status) where.status = query.status;
  if (query.paymentStatus) where.paymentStatus = query.paymentStatus;
  if (query.q) {
    where.user = {
      OR: [
        { fullName: { contains: query.q, mode: 'insensitive' } },
        { studentId: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
      ],
    };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.registration.count({ where }),
    prisma.registration.findMany({
      where,
      orderBy: [{ registeredAt: 'asc' }],
      skip,
      take,
      select: {
        status: true,
        paymentStatus: true,
        registeredAt: true,
        user: { select: { fullName: true, studentId: true } },
      },
    }),
  ]);

  return {
    data: rows.map((r) => ({
      studentName: r.user.fullName,
      studentId: r.user.studentId,
      status: r.status,
      paymentStatus: r.paymentStatus,
      registeredAt: r.registeredAt,
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}

// ---------------------------------------------------------------------------
// 3. Payment submission and verification summary
// ---------------------------------------------------------------------------

export async function paymentSummary(principal, eventId) {
  const prisma = getPrisma();
  const event = await resolveReportableEvent(principal, eventId);

  // Financial detail (verified amount) is restricted to callers who may read an
  // event's payments (assigned verifiers / payment managers); a report reader
  // without that grant sees counts only. See ROLE-PERMISSIONS §4.4.
  const canSeeAmounts =
    principal.isSuperAdmin ||
    hasEventGrant(principal, eventId, ['payment:read_assigned', 'payment:configure']) ||
    hasDeptGrant(principal, event.departmentId, ['payment:read_assigned', 'payment:configure']);

  const [submissionGroups, reviewGroups, totalAmount] = await Promise.all([
    prisma.paymentSubmission.groupBy({
      by: ['status'],
      where: { registration: { eventId } },
      _count: { _all: true },
    }),
    prisma.paymentReview.groupBy({
      by: ['decision'],
      where: { submission: { registration: { eventId } } },
      _count: { _all: true },
    }),
    canSeeAmounts
      ? prisma.paymentSubmission.aggregate({
          where: { registration: { eventId }, status: 'VERIFIED' },
          _sum: { amount: true },
        })
      : Promise.resolve({ _sum: { amount: null } }),
  ]);

  const submissions = {};
  for (const row of submissionGroups) submissions[row.status] = row._count._all;

  const decisions = {};
  for (const row of reviewGroups) decisions[row.decision] = row._count._all;

  let verifiedAmount = null;
  if (canSeeAmounts) {
    verifiedAmount = totalAmount._sum.amount ? totalAmount._sum.amount.toString() : '0';
  }

  return {
    eventId,
    submissions,
    decisions,
    // null (not "0") when the caller may not see financial amounts, so a zero
    // balance is never confused with "no permission".
    verifiedAmount,
  };
}

// ---------------------------------------------------------------------------
// 4. Attendance summary
// ---------------------------------------------------------------------------

export async function attendanceSummary(principal, eventId) {
  const prisma = getPrisma();
  const event = await resolveReportableEvent(principal, eventId);

  const [byMethod, attendanceTotal, confirmed] = await Promise.all([
    prisma.attendanceRecord.groupBy({ by: ['method'], where: { eventId }, _count: { _all: true } }),
    prisma.attendanceRecord.count({ where: { eventId } }),
    prisma.registration.count({ where: { eventId, status: 'CONFIRMED' } }),
  ]);

  const methods = {};
  for (const row of byMethod) methods[row.method] = row._count._all;

  const percentage = confirmed > 0 ? Math.round((attendanceTotal / confirmed) * 1000) / 10 : 0;

  return {
    eventId: event.id,
    confirmedRegistrations: confirmed,
    attended: attendanceTotal,
    attendancePercentage: percentage,
    byMethod: { QR: methods.QR ?? 0, MANUAL: methods.MANUAL ?? 0 },
  };
}

// ---------------------------------------------------------------------------
// 5. Committee task summary
// ---------------------------------------------------------------------------

export async function committeeTaskSummary(principal, eventId) {
  const prisma = getPrisma();
  await resolveReportableEvent(principal, eventId);

  const [groups, committees] = await Promise.all([
    prisma.committeeTask.groupBy({
      by: ['status'],
      where: { committee: { eventId } },
      _count: { _all: true },
    }),
    prisma.committee.count({ where: { eventId } }),
  ]);

  const byStatus = {};
  let total = 0;
  for (const row of groups) {
    byStatus[row.status] = row._count._all;
    total += row._count._all;
  }
  for (const s of ['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']) byStatus[s] ??= 0;

  return { eventId, committees, totalTasks: total, byStatus };
}

export { resolveReportableEvent };
