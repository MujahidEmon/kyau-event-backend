import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { revokeEventTickets } from '../attendance/tickets.service.js';
import { notifyEventUpdate } from '../notifications/notifications.service.js';
import { canTransition, nextStatus, deriveEventState, EDITABLE_STATUSES } from './events.constants.js';

const SORTABLE = ['startAt', 'createdAt', 'title', 'publishedAt'];

const PUBLIC_SELECT = {
  id: true,
  title: true,
  slug: true,
  description: true,
  categoryId: true,
  departmentId: true,
  status: true,
  visibility: true,
  audience: true,
  venue: true,
  timezone: true,
  startAt: true,
  endAt: true,
  registrationOpenAt: true,
  registrationCloseAt: true,
  capacity: true,
  registeredCount: true,
  requiresApproval: true,
  publishedAt: true,
  coverMediaId: true,
  contactEmail: true,
  contactPhone: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  department: { select: { id: true, name: true, code: true } },
};

const ADMIN_SELECT = {
  ...PUBLIC_SELECT,
  createdById: true,
  approvedById: true,
  approvedAt: true,
};

function slugify(title) {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
}

async function uniqueSlug(prisma, title, ignoreId = null) {
  const base = slugify(title) || 'event';
  let candidate = base;
  let n = 1;
  // Bounded retry; slugs also collide only on identical titles.
  while (n < 50) {
    const clash = await prisma.event.findFirst({
      where: { slug: candidate, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
      select: { id: true },
    });
    if (!clash) return candidate;
    n += 1;
    candidate = `${base}-${n}`;
  }
  return `${base}-${Date.now()}`;
}

function toResponse(event, { admin = false, now = new Date() } = {}) {
  const base = admin ? event : stripAdminFields(event);
  return { ...base, derivedState: deriveEventState(event, now) };
}

function stripAdminFields(event) {
  const { createdById, approvedById, approvedAt, ...rest } = event;
  void createdById;
  void approvedById;
  void approvedAt;
  return rest;
}

/**
 * Scope guard for a single event. Returns the event or throws 404.
 *
 * - Super Admin / users with a global read grant: any event.
 * - Department scope: only events in a department they administer.
 * - Event scope: only events they are assigned to.
 */
function assertCanSee(principal, event, permission) {
  if (principal.isSuperAdmin) return;

  const globalOk = principal.globalPermissions.has(permission) || principal.globalPermissions.has('*');
  if (globalOk) return;

  if (principal.departmentPermissions.has(event.departmentId)) {
    const granted = principal.departmentPermissions.get(event.departmentId);
    if (granted.has(permission) || granted.has('event:*')) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const granted = principal.eventPermissions.get(event.id);
    if (granted.has(permission) || granted.has('event:*')) return;
  }
  throw new NotFoundError('Event not found');
}

/** Management list scope: null = all events. */
function managementScope(principal) {
  if (principal.isSuperAdmin) return null;
  const deptIds = [...principal.departmentPermissions.keys()];
  const eventIds = [...principal.eventPermissions.keys()];
  if (deptIds.length === 0 && eventIds.length === 0) throw new ForbiddenError();
  return { deptIds, eventIds };
}

export async function listPublicEvents(query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const orderBy = buildOrderBy(query.sort, SORTABLE, { defaultSort: 'startAt' }) ?? [{ startAt: 'asc' }];

  const where = { status: 'PUBLISHED', visibility: 'PUBLIC' };
  if (query.q) where.OR = [
    { title: { contains: query.q, mode: 'insensitive' } },
    { description: { contains: query.q, mode: 'insensitive' } },
  ];
  if (query.categoryId) where.categoryId = query.categoryId;
  if (query.departmentId) where.departmentId = query.departmentId;
  if (query.startAfter) where.startAt = { ...(where.startAt ?? {}), gte: query.startAfter };
  if (query.startBefore) where.startAt = { ...(where.startAt ?? {}), lte: query.startBefore };
  // "has_capacity" is applied after the query: comparing a column to another
  // column is not expressible in the Prisma filter DSL.
  const onlyAvailable = query.availability === 'has_capacity';

  const [total, rows] = await prisma.$transaction([
    prisma.event.count({ where }),
    prisma.event.findMany({ where, orderBy, skip, take, select: PUBLIC_SELECT }),
  ]);

  const now = new Date();
  const filtered = onlyAvailable ? rows.filter((e) => e.registeredCount < e.capacity) : rows;
  return {
    data: filtered.map((row) => toResponse(row, { now })),
    meta: buildPaginationMeta({ page, limit, total: onlyAvailable ? filtered.length : total }),
  };
}

export async function listManagedEvents(query, principal) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const orderBy = buildOrderBy(query.sort, SORTABLE, { defaultSort: '-createdAt' }) ?? [{ createdAt: 'desc' }];

  const scope = managementScope(principal);
  const where = {};
  if (scope) {
    if (query.departmentId && !scope.deptIds.includes(query.departmentId)) throw new ForbiddenError();
    where.OR = [
      { departmentId: { in: scope.deptIds.length ? scope.deptIds : ['00000000-0000-0000-0000-000000000000'] } },
      { id: { in: scope.eventIds.length ? scope.eventIds : ['00000000-0000-0000-0000-000000000000'] } },
    ];
  }
  if (query.departmentId) where.departmentId = query.departmentId;
  if (query.status) where.status = query.status;
  if (query.visibility) where.visibility = query.visibility;
  if (query.categoryId) where.categoryId = query.categoryId;
  if (query.q) where.title = { contains: query.q, mode: 'insensitive' };

  const [total, rows] = await prisma.$transaction([
    prisma.event.count({ where }),
    prisma.event.findMany({ where, orderBy, skip, take, select: ADMIN_SELECT }),
  ]);

  return { data: rows.map((row) => toResponse(row, { admin: true })), meta: buildPaginationMeta({ page, limit, total }) };
}

export async function getEvent(id, principal) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!event) throw new NotFoundError('Event not found');

  // Public visibility allows any authenticated caller to read published events.
  const isPublic = event.status === 'PUBLISHED' && event.visibility === 'PUBLIC';
  if (isPublic) return toResponse(event, { admin: false });

  assertCanSee(principal, event, 'event:read_assigned');
  return toResponse(event, { admin: true });
}

export async function getStatusHistory(id, principal, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id }, select: { id: true, departmentId: true, status: true, visibility: true } });
  if (!event) throw new NotFoundError('Event not found');
  if (!(event.status === 'PUBLISHED' && event.visibility === 'PUBLIC')) {
    assertCanSee(principal, event, 'event:read_assigned');
  }

  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId: id };
  const [total, rows] = await prisma.$transaction([
    prisma.eventStatusHistory.count({ where }),
    prisma.eventStatusHistory.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }],
      skip,
      take,
      select: {
        id: true,
        fromStatus: true,
        toStatus: true,
        reason: true,
        createdAt: true,
        actor: { select: { id: true, fullName: true } },
      },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

async function assertCategoryActive(prisma, categoryId) {
  const category = await prisma.eventCategory.findUnique({ where: { id: categoryId } });
  if (!category) throw new NotFoundError('Event category not found');
  if (!category.isActive) throw new UnprocessableError('Event category is not active', 'category_inactive');
  return category;
}

export async function createEvent(principal, input, { ip } = {}) {
  const prisma = getPrisma();

  // Department scope: a non-super-admin may only create events in a department
  // they hold event:create for.
  if (!principal.isSuperAdmin) {
    const deptGranted = principal.departmentPermissions.get(input.departmentId);
    if (!deptGranted || !deptGranted.has('event:create')) {
      throw new ForbiddenError('You cannot create events for that department');
    }
  }

  await assertCategoryActive(prisma, input.categoryId);
  const department = await prisma.department.findUnique({ where: { id: input.departmentId }, select: { id: true } });
  if (!department) throw new NotFoundError('Department not found');

  const slug = await uniqueSlug(prisma, input.title);

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.create({
      data: { ...input, slug, createdById: principal.userId, status: 'DRAFT' },
      select: ADMIN_SELECT,
    });
    await tx.eventStatusHistory.create({
      data: { eventId: event.id, fromStatus: null, toStatus: 'DRAFT', actorId: principal.userId },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'event.create', targetType: 'event', targetId: event.id, after: { title: event.title, status: event.status }, ip },
      tx,
    );
    return toResponse(event, { admin: true });
  });
}

export async function updateEvent(principal, id, input, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.event.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!before) throw new NotFoundError('Event not found');
  assertCanSee(principal, before, 'event:update');

  if (!EDITABLE_STATUSES.includes(before.status)) {
    throw new ConflictError(`Cannot edit an event in ${before.status} status`, 'invalid_transition');
  }

  // Once registrations exist, the fields that would invalidate them are locked
  // (STATE-TRANSITIONS §1.5; overriding requires an explicit decision D-23).
  const lockedFields = ['startAt', 'endAt', 'capacity', 'registrationCloseAt'];
  const attemptsLocked = lockedFields.some((f) => input[f] !== undefined);
  if (attemptsLocked && before.registeredCount > 0) {
    throw new UnprocessableError(
      'Cannot change dates or capacity once registrations exist',
      'event_locked_after_registrations',
    );
  }

  if (input.categoryId) await assertCategoryActive(prisma, input.categoryId);
  if (input.departmentId && input.departmentId !== before.departmentId) {
    throw new ForbiddenError('Cannot move an event to another department');
  }

  const data = { ...input };
  if (input.title && input.title !== before.title) {
    data.slug = await uniqueSlug(prisma, input.title, id);
  }

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.update({ where: { id }, data, select: ADMIN_SELECT });
    await recordAudit(
      { actorId: principal.userId, action: 'event.update', targetType: 'event', targetId: id, before: { title: before.title, status: before.status }, after: { title: event.title, status: event.status }, ip },
      tx,
    );
    return toResponse(event, { admin: true });
  });
}

/**
 * Apply a lifecycle action. This is the ONLY place event status changes.
 */
export async function transitionEvent(principal, id, action, { reason = null, ip = null } = {}) {
  const prisma = getPrisma();
  const before = await prisma.event.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!before) throw new NotFoundError('Event not found');

  assertCanSee(principal, before, `event:${action}`);

  if (!canTransition(action, before.status)) {
    throw new ConflictError(
      `Cannot ${action} an event in ${before.status} status`,
      'invalid_transition',
    );
  }

  if (action === 'complete' && new Date(before.endAt).getTime() > Date.now()) {
    throw new UnprocessableError('Cannot complete an event that has not ended', 'event_not_ended');
  }

  if (action === 'publish') {
    // Required public fields must be present before publication.
    if (!before.title || !before.description || !before.venue) {
      throw new UnprocessableError('Event is missing required public fields', 'event_incomplete');
    }
    if (new Date(before.endAt).getTime() <= Date.now()) {
      throw new UnprocessableError('Cannot publish an event whose end time has passed', 'event_window_invalid');
    }
  }

  const to = nextStatus(action);
  const data = { status: to };
  if (action === 'approve') {
    data.approvedById = principal.userId;
    data.approvedAt = new Date();
  }
  if (action === 'publish') data.publishedAt = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const event = await tx.event.update({ where: { id }, data, select: ADMIN_SELECT });
    await tx.eventStatusHistory.create({
      data: {
        eventId: id,
        fromStatus: before.status,
        toStatus: to,
        actorId: principal.userId,
        reason,
      },
    });

    // STATE-TRANSITIONS §1.3 E-6: cancelling an event must invalidate tickets,
    // otherwise a cancelled event still accepts QR check-in.
    let revokedTickets = 0;
    if (action === 'cancel') {
      revokedTickets = await revokeEventTickets(tx, id, {
        actorId: principal.userId,
        reason: reason ?? 'event_cancelled',
      });
      // Free the capacity held by active registrations so the numbers reflect
      // that the event will not run.
      await tx.registration.updateMany({
        where: { eventId: id, status: { in: ['PENDING', 'APPROVED', 'CONFIRMED'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: `event.${action}`,
        targetType: 'event',
        targetId: id,
        before: { status: before.status },
        after: { status: to, reason, revokedTickets },
        ip,
      },
      tx,
    );

    // Recipients for the cancellation notice, resolved inside the transaction.
    const recipients =
      action === 'cancel'
        ? await tx.registration.findMany({
            where: { eventId: id },
            select: { userId: true },
            distinct: ['userId'],
          })
        : [];

    return { event: toResponse(event, { admin: true }), recipients: recipients.map((r) => r.userId) };
  });

  // Notify AFTER commit (fire-and-forget, never affects the transition).
  if (action === 'cancel' && result.recipients.length > 0) {
    notifyEventUpdate(result.recipients, {
      eventId: id,
      eventTitle: before.title,
      message: 'this event has been cancelled',
    }).catch(() => {});
  }

  return result.event;
}

export async function updateRegistrationWindow(principal, id, input, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.event.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!before) throw new NotFoundError('Event not found');
  assertCanSee(principal, before, 'event:update');

  if (before.status !== 'PUBLISHED') {
    throw new ConflictError('Registration window can only be changed for a published event', 'invalid_transition');
  }

  const openAt = input.registrationOpenAt ?? before.registrationOpenAt;
  const closeAt = input.registrationCloseAt;

  if (new Date(closeAt).getTime() > new Date(before.startAt).getTime()) {
    throw new UnprocessableError('registrationCloseAt must be on or before the event start', 'event_window_invalid');
  }
  if (new Date(openAt).getTime() >= new Date(closeAt).getTime()) {
    throw new UnprocessableError('registrationCloseAt must be after registrationOpenAt', 'event_window_invalid');
  }

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.update({
      where: { id },
      data: { registrationOpenAt: openAt, registrationCloseAt: closeAt },
      select: ADMIN_SELECT,
    });
    await recordAudit(
      { actorId: principal.userId, action: 'event.registration_window', targetType: 'event', targetId: id, after: { registrationOpenAt: openAt, registrationCloseAt: closeAt }, ip },
      tx,
    );
    return toResponse(event, { admin: true });
  });
}
