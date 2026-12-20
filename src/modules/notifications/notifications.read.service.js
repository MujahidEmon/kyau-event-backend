import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { notifyEventAnnouncement } from './notifications.service.js';

// ---------------------------------------------------------------------------
// In-app notifications (owner-only)
// ---------------------------------------------------------------------------

export async function listMine(userId, query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);

  const where = { userId };
  if (query.read === 'true') where.readAt = { not: null };
  if (query.read === 'false') where.readAt = null;
  if (query.type) where.type = query.type;

  const [total, rows] = await prisma.$transaction([
    prisma.notification.count({ where }),
    prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take,
      select: { id: true, type: true, title: true, body: true, data: true, readAt: true, createdAt: true },
    }),
  ]);

  const unread = await prisma.notification.count({ where: { userId, readAt: null } });

  return { data: rows, meta: { ...buildPaginationMeta({ page, limit, total }), unread } };
}

/**
 * Mark one notification read. Scoped to the caller: another user's notification
 * is reported as 404 so its existence is not disclosed.
 */
export async function markRead(userId, id) {
  const prisma = getPrisma();
  const notification = await prisma.notification.findUnique({
    where: { id },
    select: { id: true, userId: true, readAt: true },
  });
  if (!notification || notification.userId !== userId) {
    throw new NotFoundError('Notification not found');
  }
  if (notification.readAt) return { id, read: true, changed: false };

  await prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
  return { id, read: true, changed: true };
}

export async function markAllRead(userId) {
  const prisma = getPrisma();
  const result = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count };
}

// ---------------------------------------------------------------------------
// Event announcements
// ---------------------------------------------------------------------------

function canManageEvent(principal, event) {
  if (principal.isSuperAdmin) return true;
  if (principal.globalPermissions.has('event:update') || principal.globalPermissions.has('*')) return true;
  const ev = principal.eventPermissions.get(event.id);
  if (ev && (ev.has('event:update') || ev.has('*'))) return true;
  const dept = principal.departmentPermissions.get(event.departmentId);
  return Boolean(dept && (dept.has('event:update') || dept.has('*')));
}

/** Recipients: confirmed registrants of the event. */
async function eventRecipients(prisma, eventId) {
  const rows = await prisma.registration.findMany({
    where: { eventId, status: 'CONFIRMED' },
    select: { userId: true },
  });
  return [...new Set(rows.map((r) => r.userId))];
}

export async function listAnnouncements(principal, eventId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');

  // Staff with event rights, or participants of that event, may read.
  let allowed = principal.isSuperAdmin || canManageEvent(principal, event);
  if (!allowed) {
    const registration = await prisma.registration.findFirst({
      where: { eventId, userId: principal.userId },
      select: { id: true },
    });
    allowed = Boolean(registration);
  }
  if (!allowed) throw new NotFoundError('Event not found');

  return prisma.announcement.findMany({
    where: { eventId },
    orderBy: [{ createdAt: 'desc' }],
    select: { id: true, title: true, body: true, createdAt: true, createdBy: { select: { id: true, fullName: true } } },
  });
}

export async function createAnnouncement(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, departmentId: true, title: true },
  });
  if (!event) throw new NotFoundError('Event not found');
  if (!canManageEvent(principal, event)) {
    throw new ForbiddenError('You cannot post announcements for this event');
  }

  const announcement = await prisma.$transaction(async (tx) => {
    const created = await tx.announcement.create({
      data: { eventId, title: input.title, body: input.body, createdById: principal.userId },
      select: { id: true, title: true, body: true, createdAt: true },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'announcement.create', targetType: 'event', targetId: eventId, after: { announcementId: created.id }, ip },
      tx,
    );
    return created;
  });

  // Deliver in-app notifications AFTER the write commits. This is fire-and-forget
  // and non-blocking: a delivery failure never affects the announcement.
  const recipients = await eventRecipients(prisma, eventId);
  notifyEventAnnouncement(recipients, { eventId, eventTitle: event.title, title: input.title }).catch(() => {});

  return { ...announcement, notified: recipients.length };
}
