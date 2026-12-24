import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { hashToken } from '../../utils/crypto.js';
import { parseTicketQrToken } from './tickets.service.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { assertEventPermission, can } from '../access-control/access-control.service.js';
import {
  isWithinCheckinWindow,
  CHECKIN_EVENT_STATUSES,
} from './attendance.constants.js';

const SORTABLE = ['checkedInAt', 'createdAt'];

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
    result: 'VALID',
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

  await assertEventPermission(principal, eventId, 'attendance:checkin');
  assertEventOpen(event);

  const tokenHash = hashToken(rawToken);
  const qrToken = parseTicketQrToken(rawToken);

  return prisma.$transaction(async (tx) => {
    // Atomic one-shot claim scoped to this event. Signed ticket QR tokens are
    // verified by signature + ticket row; legacy random tokens by stored hash.
    let claimed = [];
    if (qrToken) {
      claimed = await tx.$queryRaw`
        UPDATE tickets
           SET used_at = now(), used_by = ${principal.userId}::uuid, status = 'USED'
         WHERE id = ${qrToken.ticketId}::uuid
           AND issued_at = ${new Date(qrToken.issuedAtMs)}
           AND used_at IS NULL
           AND status = 'ACTIVE'
           AND event_id = ${eventId}::uuid
         RETURNING id, registration_id
      `;
    }
    if (claimed.length === 0) {
      claimed = await tx.$queryRaw`
        UPDATE tickets
           SET used_at = now(), used_by = ${principal.userId}::uuid, status = 'USED'
         WHERE token_hash = ${tokenHash}
           AND used_at IS NULL
           AND status = 'ACTIVE'
           AND event_id = ${eventId}::uuid
        RETURNING id, registration_id
      `;
    }

    if (claimed.length === 0) {
      // Distinguish causes without leaking the ticket across events.
      const ticket = await tx.ticket.findFirst({
        where: {
          OR: [
            { tokenHash },
            ...(qrToken ? [{ id: qrToken.ticketId }] : []),
          ],
        },
        select: { id: true, status: true, eventId: true, usedAt: true, issuedAt: true },
      });
      if (!ticket) throw new NotFoundError('Invalid ticket');
      if (qrToken && new Date(ticket.issuedAt).getTime() !== qrToken.issuedAtMs) {
        throw new NotFoundError('Invalid ticket');
      }
      if (ticket.eventId !== eventId) {
        // Do not disclose that the ticket belongs to a different event.
        throw new NotFoundError('Invalid ticket');
      }
      if (ticket.status === 'REVOKED') throw new ConflictError('Ticket has been revoked', 'ticket_revoked');
      if (ticket.status === 'USED' || ticket.usedAt) {
        throw new ConflictError('Ticket has already been used', 'ticket_already_used');
      }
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

    let record;
    try {
      record = await tx.attendanceRecord.create({
        data: {
          registrationId,
          eventId,
          method: 'QR',
          checkedInById: principal.userId,
          checkedInAt: new Date(),
        },
        select: ATTENDANCE_SELECT,
      });
    } catch (err) {
      if (err?.code === 'P2002') {
        throw new ConflictError('Participant is already checked in', 'already_checked_in');
      }
      throw err;
    }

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

  await assertEventPermission(principal, eventId, 'attendance:manual_checkin');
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
      data: { status: 'USED', usedAt: new Date(), usedById: principal.userId },
    });

    let record;
    try {
      record = await tx.attendanceRecord.create({
        data: {
          registrationId,
          eventId,
          method: 'MANUAL',
          checkedInById: principal.userId,
          checkedInAt: new Date(),
        },
        select: ATTENDANCE_SELECT,
      });
    } catch (err) {
      if (err?.code === 'P2002') {
        throw new ConflictError('Participant is already checked in', 'already_checked_in');
      }
      throw err;
    }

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
 * Undo/reinstate/edit attendance. Append-only correction history.
 *
 * Authorization: `attendance:correct` (the route gate) must be matched by an
 * object-level check. A department admin holds that key at DEPARTMENT scope but
 * may hold no event assignment, so the event-staff-only check below would wrongly
 * lock them out. Correcting therefore accepts an operational assignment OR a
 * department/event grant for this event.
 */
export async function correctAttendance(principal, attendanceId, { correctionType, reason, method, checkedInAt }, { ip = null } = {}) {
  const prisma = getPrisma();

  return prisma.$transaction(async (tx) => {
    const record = await tx.attendanceRecord.findUnique({
      where: { id: attendanceId },
      select: { id: true, registrationId: true, eventId: true, method: true, checkedInAt: true },
    });
    if (!record) throw new NotFoundError('Attendance record not found');

    await assertEventPermission(principal, record.eventId, 'attendance:correct');

    if (correctionType === 'EDIT' && checkedInAt !== undefined) {
      const event = await tx.event.findUnique({
        where: { id: record.eventId },
        select: { startAt: true, endAt: true },
      });
      if (
        !event ||
        checkedInAt.getTime() > Date.now() ||
        !isWithinCheckinWindow(event, checkedInAt)
      ) {
        throw new UnprocessableError(
          'Corrected check-in time must be within the event check-in window and not in the future',
          'checkin_window_closed',
        );
      }
    }

    // EDIT changes fields on the live record; UNDO removes it and frees the
    // ticket; REINSTATE is intentionally not a separate operation (reinstating a
    // participant whose attendance was undone is done by checking them in again,
    // which re-issues attendance and marks the ticket used).
    if (correctionType === 'REINSTATE') {
      throw new UnprocessableError(
        'Attendance cannot be reinstated directly; check the participant in again instead',
        'reinstatement_not_supported',
      );
    }

    if (correctionType === 'EDIT' && method === undefined && checkedInAt === undefined) {
      throw new UnprocessableError(
        'An edit correction needs a new method or check-in time',
        'correction_requires_changes',
      );
    }

    await tx.attendanceCorrection.create({
      data: {
        attendanceId,
        correctionType,
        reason,
        actorId: principal.userId,
        eventId: record.eventId,
        registrationId: record.registrationId,
        snapshot: { method: record.method, checkedInAt: record.checkedInAt },
      },
    });

    if (correctionType === 'UNDO') {
      // Reset the ticket to ACTIVE so the participant may be checked in again.
      await tx.ticket.updateMany({
        where: {
          registrationId: record.registrationId,
          status: { in: ['USED', 'ACTIVE'] },
          usedAt: { not: null },
        },
        data: { status: 'ACTIVE', usedAt: null, usedById: null },
      });
      await tx.attendanceRecord.delete({ where: { id: attendanceId } });
      // A certificate certifies attendance, so it cannot outlive it. If the
      // participant is checked in again, staff can reissue the certificate.
      const revoked = await tx.certificate.updateMany({
        where: { registrationId: record.registrationId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: `Attendance undone: ${reason}`.slice(0, 500) },
      });
      if (revoked.count > 0) {
        await recordAudit(
          { actorId: principal.userId, action: 'certificate.revoke', targetType: 'registration', targetId: record.registrationId, after: { status: 'REVOKED', reason: 'attendance_undone' }, ip },
          tx,
        );
      }
    } else if (correctionType === 'EDIT') {
      await tx.attendanceRecord.update({
        where: { id: attendanceId },
        data: {
          ...(method !== undefined ? { method } : {}),
          ...(checkedInAt !== undefined ? { checkedInAt } : {}),
        },
      });
    }

    await recordAudit(
      { actorId: principal.userId, action: `attendance.correction.${correctionType.toLowerCase()}`, targetType: 'registration', targetId: record.registrationId, after: { attendanceId, reason, method, checkedInAt }, ip },
      tx,
    );

    return { attendanceId, correctionType, reason, eventId: record.eventId, recordedAt: new Date() };
  });
}

export async function listEventAttendance(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');

  // Staff-only read. A caller with the capability elsewhere but no grant on
  // THIS event gets 404 so the event's existence is not disclosed.
  if (!principal.isSuperAdmin) {
    const allowed = can(principal, 'attendance:read_assigned', {
      eventId,
      departmentId: event.departmentId,
    });
    if (!allowed) throw new NotFoundError('Event not found');
  }

  const { page, limit, skip, take } = getPagination(query);

  // SEC-3 (security audit): a SCANNER operates a door and does not need the
  // full participant roll with names. Only callers with a management-level
  // grant (department admin, organizer, Super Admin) receive names; a scanner
  // receives registration ids and check-in metadata, supporting feature parity
  // for "who has been checked in" without widening PII exposure.
  const canSeeNames =
    principal.isSuperAdmin ||
    can(principal, ['registration:read_participant_data', 'attendance:correct'], {
      mode: 'any',
      eventId,
      departmentId: event.departmentId,
    });

  const where = { eventId };
  if (query.method) where.method = query.method;
  // Name search is only applied when the caller may see names, otherwise the
  // row count would become a name oracle for scanners.
  if (query.q && canSeeNames) {
    where.registration = { user: { fullName: { contains: query.q, mode: 'insensitive' } } };
  }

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
  if (query.method) where.method = query.method;
  if (query.q) {
    where.event = { title: { contains: query.q, mode: 'insensitive' } };
  }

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

/**
 * Minimal participant lookup for manual check-in.
 *
 * Scanners hold attendance:manual_checkin but not necessarily registration
 * read access, so this returns only the fields needed to identify a participant
 * at the door.
 */
export async function lookupManualCheckinParticipants(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, departmentId: true },
  });
  if (!event) throw new NotFoundError('Event not found');
  if (!principal.isSuperAdmin) {
    const allowed = can(principal, 'attendance:manual_checkin', {
      eventId,
      departmentId: event.departmentId,
    });
    if (!allowed) throw new NotFoundError('Event not found');
  }

  const where = { eventId, status: { in: ['PENDING', 'APPROVED', 'CONFIRMED'] } };
  if (query.q) {
    where.user = {
      OR: [
        { fullName: { contains: query.q, mode: 'insensitive' } },
        { studentId: { contains: query.q, mode: 'insensitive' } },
      ],
    };
  }
  const rows = await prisma.registration.findMany({
    where,
    orderBy: { registeredAt: 'asc' },
    take: query.limit ?? 25,
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      user: { select: { fullName: true, studentId: true } },
      attendance: { select: { id: true } },
    },
  });
  return rows.map((row) => ({
    registrationId: row.id,
    participantName: row.user.fullName,
    studentId: row.user.studentId,
    status: row.status,
    paymentStatus: row.paymentStatus,
    checkedIn: Boolean(row.attendance),
  }));
}
