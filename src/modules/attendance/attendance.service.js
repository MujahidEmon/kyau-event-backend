import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { hashToken } from '../../utils/crypto.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import {
  isWithinCheckinWindow,
  CHECKIN_EVENT_STATUSES,
  MANUAL_CHECKIN_ASSIGNMENTS,
} from './attendance.constants.js';

const SORTABLE = ['checkedInAt', 'createdAt'];

/**
 * Authoritative staff check for an event.
 *
 * The caller must be assigned to THIS event, as SCANNER or ORGANIZER (the two
 * assignment types that carry attendance permissions). An assignment to another
 * event grants nothing here. Super Admin may operate anywhere.
 *
 * @param {'QR'|'MANUAL'} method
 */
async function assertEventStaff(prisma, principal, eventId, method) {
  if (principal.isSuperAdmin) return;

  const assignments = await prisma.eventAssignment.findMany({
    where: { eventId, userId: principal.userId },
    select: { assignmentType: true },
  });
  const types = new Set(assignments.map((a) => a.assignmentType));

  if (method === 'QR') {
    if (types.has('SCANNER') || types.has('ORGANIZER')) return;
    throw new ForbiddenError('You are not assigned to scan for this event');
  }

  // MANUAL — D-26: operational assignment required; plain volunteer/committee
  // membership is not sufficient.
  if (MANUAL_CHECKIN_ASSIGNMENTS.some((t) => types.has(t))) return;
  throw new ForbiddenError('You are not authorized to check in participants for this event');
}

function assertEventOpen(event) {
  if (!CHECKIN_EVENT_STATUSES.includes(event.status)) {
    throw new UnprocessableError(
      `Check-in is not available for an event in ${event.status} status`,
      'event_not_checkinable',
    );
  }
  if (!isWithinCheckinWindow(event)) {
    throw new UnprocessableError('Check-in window is closed', 'checkin_window_closed');
  }
}

/** Minimal scanner response — no phone, email, payment, or token data. */
function scannerResponse(record, registration) {
  return {
    attendanceId: record.id,
    registrationId: registration.id,
    participantName: registration.user.fullName,
    eventId: record.eventId,
    method: record.method,
    checkedInAt: record.checkedInAt,
    status: 'CHECKED_IN',
  };
}

const ATTENDANCE_SELECT = {
  id: true,
  registrationId: true,
  eventId: true,
  method: true,
  checkedInAt: true,
  checkedInBy: { select: { id: true, fullName: true } },
};

/**
 * QR check-in.
 *
 * Concurrency: the single atomic statement
 *   UPDATE tickets SET used_at = now(), used_by = $staff
 *   WHERE token_hash = $h AND used_at IS NULL AND event_id = $event
 *   RETURNING ...
 * guarantees exactly one success under concurrent scans. The unique
 * `attendance_records.registration_id` is a second, independent backstop.
 */
export async function checkInWithQr(principal, eventId, rawToken, { ip = null } = {}) {
  const prisma = getPrisma();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, status: true, startAt: true, endAt: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  await assertEventStaff(prisma, principal, eventId, 'QR');
  assertEventOpen(event);

  const tokenHash = hashToken(rawToken);

  return prisma.$transaction(async (tx) => {
    // Atomic one-shot claim scoped to this event.
    const claimed = await tx.$queryRaw`
      UPDATE tickets
         SET used_at = now(), used_by = ${principal.userId}::uuid
       WHERE token_hash = ${tokenHash}
         AND used_at IS NULL
         AND status = 'ACTIVE'
         AND event_id = ${eventId}::uuid
      RETURNING id, registration_id
    `;

    if (claimed.length === 0) {
      // Distinguish causes without leaking the ticket across events.
      const ticket = await tx.ticket.findUnique({
        where: { tokenHash },
        select: { id: true, status: true, eventId: true, usedAt: true },
      });
      if (!ticket) throw new NotFoundError('Invalid ticket');
      if (ticket.eventId !== eventId) {
        // Do not disclose that the ticket belongs to a different event.
        throw new NotFoundError('Invalid ticket');
      }
      if (ticket.status === 'REVOKED') throw new ConflictError('Ticket has been revoked', 'ticket_revoked');
      if (ticket.usedAt) throw new ConflictError('Ticket has already been used', 'ticket_already_used');
      throw new ConflictError('Ticket is not valid for check-in', 'ticket_invalid');
    }

    const { registration_id: registrationId } = claimed[0];

    const registration = await tx.registration.findUnique({
      where: { id: registrationId },
      select: { id: true, status: true, eventId: true, user: { select: { fullName: true } } },
    });

    // Registration must be confirmed and belong to this event.
    if (!registration || registration.eventId !== eventId || registration.status !== 'CONFIRMED') {
      // Roll the claim back by throwing; the transaction aborts.
      throw new ConflictError('Registration is not confirmed', 'registration_not_confirmed');
    }

    const record = await tx.attendanceRecord.create({
      data: {
        registrationId,
        eventId,
        method: 'QR',
        checkedInById: principal.userId,
        checkedInAt: new Date(),
      },
      select: ATTENDANCE_SELECT,
    });

    await recordAudit(
      { actorId: principal.userId, action: 'attendance.checkin', targetType: 'registration', targetId: registrationId, after: { method: 'QR', eventId }, ip },
      tx,
    );

    return scannerResponse(record, registration);
  });
}

/**
 * Manual check-in fallback (D-26). Requires an operational assignment and a
 * reason. Same duplicate protection as QR.
 */
export async function checkInManually(principal, eventId, { registrationId, reason }, { ip = null } = {}) {
  const prisma = getPrisma();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, status: true, startAt: true, endAt: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  await assertEventStaff(prisma, principal, eventId, 'MANUAL');
  assertEventOpen(event);

  return prisma.$transaction(async (tx) => {
    const registration = await tx.registration.findUnique({
      where: { id: registrationId },
      select: { id: true, status: true, eventId: true, user: { select: { fullName: true } } },
    });
    if (!registration || registration.eventId !== eventId) {
      throw new NotFoundError('Registration not found');
    }
    if (registration.status !== 'CONFIRMED') {
      throw new ConflictError('Registration is not confirmed', 'registration_not_confirmed');
    }

    const existing = await tx.attendanceRecord.findUnique({ where: { registrationId } });
    if (existing) throw new ConflictError('Participant is already checked in', 'already_checked_in');

    // Mark the active ticket used, if any (keeps ticket and attendance in sync).
    await tx.ticket.updateMany({
      where: { registrationId, status: 'ACTIVE', usedAt: null },
      data: { usedAt: new Date(), usedById: principal.userId },
    });

    const record = await tx.attendanceRecord.create({
      data: {
        registrationId,
        eventId,
        method: 'MANUAL',
        checkedInById: principal.userId,
        checkedInAt: new Date(),
      },
      select: ATTENDANCE_SELECT,
    });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'attendance.manual_checkin',
        targetType: 'registration',
        targetId: registrationId,
        after: { method: 'MANUAL', eventId, reason },
        ip,
      },
      tx,
    );

    return scannerResponse(record, registration);
  });
}

/**
 * Undo/reinstate/edit attendance. Append-only correction history; the record
 * itself is soft-toggled via deletion on UNDO (D-31: ticket used_at reset).
 */
export async function correctAttendance(principal, attendanceId, { correctionType, reason }, { ip = null } = {}) {
  const prisma = getPrisma();

  return prisma.$transaction(async (tx) => {
    const record = await tx.attendanceRecord.findUnique({
      where: { id: attendanceId },
      select: { id: true, registrationId: true, eventId: true, method: true },
    });
    if (!record) throw new NotFoundError('Attendance record not found');

    // Only event staff (QR/manual authority) may correct attendance.
    const event = await tx.event.findUnique({ where: { id: record.eventId }, select: { id: true, departmentId: true } });
    await assertEventStaff(tx, principal, record.eventId, 'MANUAL');

    await tx.attendanceCorrection.create({
      data: {
        attendanceId,
        correctionType,
        reason,
        actorId: principal.userId,
        eventId: record.eventId,
        registrationId: record.registrationId,
        snapshot: { method: record.method },
      },
    });

    if (correctionType === 'UNDO') {
      // Reset the ticket to ACTIVE so the participant may be checked in again.
      await tx.ticket.updateMany({
        where: { registrationId: record.registrationId, usedAt: { not: null } },
        data: { usedAt: null, usedById: null },
      });
      await tx.attendanceRecord.delete({ where: { id: attendanceId } });
    }

    await recordAudit(
      { actorId: principal.userId, action: `attendance.correction.${correctionType.toLowerCase()}`, targetType: 'registration', targetId: record.registrationId, after: { attendanceId, reason }, ip },
      tx,
    );

    return { attendanceId, correctionType, reason, eventId: event.id, recordedAt: new Date() };
  });
}

export async function listEventAttendance(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');

  // Staff-only read (QR or manual authority, or department admin via read key).
  if (!principal.isSuperAdmin) {
    const assignments = await prisma.eventAssignment.findMany({
      where: { eventId, userId: principal.userId },
      select: { assignmentType: true },
    });
    const hasAssignment = assignments.length > 0;
    const deptGranted = principal.departmentPermissions.get(event.departmentId);
    const canReadDept = deptGranted && (deptGranted.has('attendance:read_assigned') || deptGranted.has('*'));
    if (!hasAssignment && !canReadDept) throw new NotFoundError('Event not found');
  }

  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId };
  if (query.method) where.method = query.method;
  if (query.q) where.registration = { user: { fullName: { contains: query.q, mode: 'insensitive' } } };

  // SEC-3 (security audit): a SCANNER operates a door and does not need the
  // full participant roll with names. Only callers with a management-level
  // grant (department admin, organizer, Super Admin) receive names; a scanner
  // receives registration ids and check-in metadata, supporting feature parity
  // for "who has been checked in" without widening PII exposure.
  const canSeeNames =
    principal.isSuperAdmin ||
    principal.departmentPermissions.has(event.departmentId) ||
    (principal.eventPermissions.has(eventId) &&
      [...principal.eventPermissions.get(eventId)].some(
        (k) => k === 'registration:read_participant_data' || k === 'attendance:correct' || k === '*',
      ));

  const [total, rows] = await prisma.$transaction([
    prisma.attendanceRecord.count({ where }),
    prisma.attendanceRecord.findMany({
      where,
      orderBy: buildOrderBy(query.sort, SORTABLE, { defaultSort: 'checkedInAt' }) ?? [{ checkedInAt: 'asc' }],
      skip,
      take,
      select: {
        id: true,
        method: true,
        checkedInAt: true,
        registration: { select: { id: true, ...(canSeeNames ? { user: { select: { fullName: true } } } : {}) } },
        checkedInBy: { select: { id: true, fullName: true } },
      },
    }),
  ]);

  return { data: rows, meta: { ...buildPaginationMeta({ page, limit, total }), namesIncluded: canSeeNames } };
}

export async function getMyAttendance(userId, query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = { registration: { userId } };

  const [total, rows] = await prisma.$transaction([
    prisma.attendanceRecord.count({ where }),
    prisma.attendanceRecord.findMany({
      where,
      orderBy: [{ checkedInAt: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        method: true,
        checkedInAt: true,
        event: { select: { id: true, title: true, startAt: true, venue: true } },
      },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}
