import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { generateOpaqueToken, hashToken } from '../../utils/crypto.js';
import { recordAudit } from '../audit-logs/audit.service.js';

/**
 * Ticket issuance and revocation (STATE-TRANSITIONS §4).
 *
 * Security invariants:
 * - The QR payload is an OPAQUE 256-bit token. It carries no student id, phone,
 *   email, payment info, or any other personal data.
 * - Only the SHA-256 hash of the token is stored. The raw token is returned to
 *   the owner once and never persisted or logged.
 * - Only a CONFIRMED registration may hold an ACTIVE ticket.
 */

/** The opaque payload placed in the QR code. Never personal data. */
function buildQrPayload(rawToken) {
  return rawToken;
}

function toOwnerView(ticket, rawToken) {
  return {
    ticketId: ticket.id,
    eventId: ticket.eventId,
    registrationId: ticket.registrationId,
    status: ticket.status,
    issuedAt: ticket.issuedAt,
    // The raw token is shown to its owner so the QR can be rendered.
    token: rawToken,
    qrPayload: buildQrPayload(rawToken),
  };
}

/** Public-safe metadata (never includes a token or hash). */
function toSafeView(ticket) {
  return {
    ticketId: ticket.id,
    eventId: ticket.eventId,
    registrationId: ticket.registrationId,
    status: ticket.status,
    issuedAt: ticket.issuedAt,
    usedAt: ticket.usedAt,
    revokedAt: ticket.revokedAt,
  };
}

/**
 * Issue a ticket for a CONFIRMED registration. Returns the raw token exactly
 * once. Callable inside an existing transaction via `client`.
 */
export async function issueTicket(prisma, registrationId, { actorId = null, ip = null, reissuedFromId = null } = {}) {
  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: { id: true, status: true, eventId: true },
  });
  if (!registration) throw new NotFoundError('Registration not found');

  // Do not issue tickets for unconfirmed registrations.
  if (registration.status !== 'CONFIRMED') {
    throw new ConflictError(
      `Cannot issue a ticket for a registration in ${registration.status} status`,
      'registration_not_confirmed',
    );
  }

  const rawToken = generateOpaqueToken(32); // 256-bit
  const tokenHash = hashToken(rawToken);

  const ticket = await prisma.ticket.create({
    data: {
      registrationId,
      eventId: registration.eventId,
      tokenHash,
      status: 'ACTIVE',
      issuedAt: new Date(),
      reissuedFromId,
    },
  });

  await recordAudit(
    {
      actorId,
      action: reissuedFromId ? 'ticket.reissue' : 'ticket.issue',
      targetType: 'registration',
      targetId: registrationId,
      after: { ticketId: ticket.id, eventId: ticket.eventId },
      ip,
    },
    prisma,
  );

  return { ticket, rawToken };
}

/**
 * Get the owner's active ticket and return a usable raw token.
 *
 * Because only the hash is stored, a previously-issued token cannot be
 * reproduced. Retrieval therefore refreshes the ACTIVE ticket's token in place
 * (one row per active ticket, no history churn). Any previously displayed
 * screenshot stops working, which is the intended behaviour for a static QR.
 *
 * A *staff* reissue is different: it revokes the old row and creates a new one,
 * preserving the reissue chain (see reissueTicket).
 */
export async function getMyTicket(userId, registrationId) {
  const prisma = getPrisma();

  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: { id: true, userId: true, status: true, eventId: true },
  });
  // Ownership first, so another user's registration is not disclosed.
  if (!registration || registration.userId !== userId) {
    throw new NotFoundError('Registration not found');
  }
  if (registration.status !== 'CONFIRMED') {
    throw new ConflictError('A ticket is available only after the registration is confirmed', 'registration_not_confirmed');
  }

  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawToken);

  return prisma.$transaction(async (tx) => {
    const existingActive = await tx.ticket.findFirst({
      where: { registrationId, status: 'ACTIVE' },
      orderBy: { issuedAt: 'desc' },
    });

    if (existingActive) {
      const refreshed = await tx.ticket.update({
        where: { id: existingActive.id },
        data: { tokenHash },
      });
      return toOwnerView(refreshed, rawToken);
    }

    const { ticket } = await issueTicket(tx, registrationId, { actorId: userId });
    return toOwnerView(ticket, rawToken);
  });
}

/**
 * Revoke the current active ticket and issue a replacement, atomically.
 * Preserves the reissue chain (old.revokedAt set, new.reissuedFromId points back).
 */
async function rotateTicket(prisma, registration, currentActive, { actorId, ip = null } = {}) {
  return prisma.$transaction(async (tx) => {
    await tx.ticket.update({
      where: { id: currentActive.id },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    const { ticket, rawToken } = await issueTicket(tx, registration.id, {
      actorId,
      ip,
      reissuedFromId: currentActive.id,
    });
    return toOwnerView(ticket, rawToken);
  });
}

/** Staff-initiated reissue (e.g. lost phone). Requires event scope. */
export async function reissueTicket(principal, ticketId, { ip = null } = {}) {
  const prisma = getPrisma();
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { id: true, status: true, registrationId: true, eventId: true, event: { select: { departmentId: true } } },
  });
  if (!ticket) throw new NotFoundError('Ticket not found');

  const allowed =
    principal.isSuperAdmin ||
    (principal.eventPermissions.has(ticket.eventId) &&
      (principal.eventPermissions.get(ticket.eventId).has('event:assign_staff') ||
        principal.eventPermissions.get(ticket.eventId).has('*'))) ||
    (principal.departmentPermissions.has(ticket.event.departmentId) &&
      (principal.departmentPermissions.get(ticket.event.departmentId).has('event:update') ||
        principal.departmentPermissions.get(ticket.event.departmentId).has('*')));
  if (!allowed) throw new ForbiddenError('You cannot reissue this ticket');

  if (ticket.status === 'REVOKED') {
    throw new ConflictError('Ticket is already revoked; request a new ticket instead', 'ticket_revoked');
  }

  const registration = await prisma.registration.findUnique({
    where: { id: ticket.registrationId },
    select: { id: true, status: true, eventId: true },
  });
  const rotated = await rotateTicket(prisma, registration, ticket, { actorId: principal.userId, ip });
  // The raw token is returned to the requesting staff member so they can hand
  // it to the participant; it is never logged.
  return rotated;
}

/** Revoke a ticket (cancel/withdraw/event-cancel path). Idempotent. */
export async function revokeTicket(prisma, ticketId, { actorId = null, ip = null, reason = null } = {}) {
  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { id: true, status: true, registrationId: true } });
  if (!ticket) return null;
  if (ticket.status === 'REVOKED') return ticket;

  const updated = await prisma.ticket.update({
    where: { id: ticketId },
    data: { status: 'REVOKED', revokedAt: new Date() },
  });
  await recordAudit(
    {
      actorId,
      action: 'ticket.revoke',
      targetType: 'registration',
      targetId: ticket.registrationId,
      before: { status: ticket.status },
      after: { status: 'REVOKED', reason },
      ip,
    },
    prisma,
  );
  return updated;
}

/** Revoke every ticket for an event (used when an event is cancelled). */
export async function revokeEventTickets(prisma, eventId, { actorId = null, reason = null } = {}) {
  const result = await prisma.ticket.updateMany({
    where: { eventId, status: { in: ['ACTIVE', 'USED'] } },
    data: { status: 'REVOKED', revokedAt: new Date() },
  });
  if (result.count > 0) {
    await recordAudit(
      { actorId, action: 'ticket.revoke_event', targetType: 'event', targetId: eventId, after: { revoked: result.count, reason } },
      prisma,
    );
  }
  return result.count;
}

export { toSafeView };
