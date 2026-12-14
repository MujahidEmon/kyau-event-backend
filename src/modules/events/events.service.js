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
import {
  notifyEventUpdate,
  notifyEventApprovalRequest,
  notifyEventApprovalDecision,
} from '../notifications/notifications.service.js';
import {
  canTransition,
  nextStatus,
  deriveEventState,
  EDITABLE_STATUSES,
  APPROVAL_ACTIONS,
  CRITICAL_EVENT_FIELDS,
} from './events.constants.js';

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
  venueId: true,
  timezone: true,
  startAt: true,
  endAt: true,
  registrationOpenAt: true,
  registrationCloseAt: true,
  capacity: true,
  registeredCount: true,
  requiresApproval: true,
  allowWaitlist: true,
  publishedAt: true,
  coverMediaId: true,
  contactEmail: true,
  contactPhone: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  department: { select: { id: true, name: true, code: true } },
  venueRef: { select: { id: true, name: true, location: true, capacity: true } },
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
 *
 * `permission` is the event-level key (e.g. `event:read_assigned`). A department
 * role does not hold event-level keys — it holds the corresponding
 * department-level key (`event:read_dept`, `event:update`, ...). So a department
 * grant is accepted when it carries EITHER the event key or its `_dept` sibling.
 */
function assertCanSee(principal, event, permission) {
  if (principal.isSuperAdmin) return;

  const globalOk = principal.globalPermissions.has(permission) || principal.globalPermissions.has('*');
  if (globalOk) return;

  if (principal.departmentPermissions.has(event.departmentId)) {
    const granted = principal.departmentPermissions.get(event.departmentId);
    if (granted.has(permission) || granted.has('event:*') || granted.has(deptSibling(permission))) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const granted = principal.eventPermissions.get(event.id);
    if (granted.has(permission) || granted.has('event:*')) return;
  }
  throw new NotFoundError('Event not found');
}

/**
 * The department-scoped counterpart of an event-level read key. Reading an
 * event within a department is granted by `event:read_dept`, not the
 * assignment-only `event:read_assigned`.
 */
function deptSibling(permission) {
  return permission === 'event:read_assigned' ? 'event:read_dept' : permission;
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
        reviewerAuthority: true,
        stage: true,
        decision: true,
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

/**
 * A venue chosen at creation/edit time must exist and be active. It does NOT
 * need to be approved yet — booking approval is the separate allocation
 * workflow. Setting `venueId` here just records the intended room.
 */
async function assertVenueUsable(prisma, venueId) {
  const venue = await prisma.venue.findUnique({ where: { id: venueId }, select: { id: true, status: true } });
  if (!venue) throw new NotFoundError('Venue not found');
  if (venue.status !== 'ACTIVE') {
    throw new UnprocessableError('This venue is inactive', 'venue_inactive');
  }
  return venue;
}

/**
 * Determine the authority of the event's creator, which selects the approval
 * path on submit:
 *   SUPER_ADMIN → auto-approved
 *   HOD         → HOD-created, goes straight to final Super-Admin approval
 *   FACULTY     → faculty-created, enters the HOD stage first
 */
async function resolveCreatorAuthority(prisma, event) {
  const creator = await prisma.user.findUnique({
    where: { id: event.createdById },
    select: {
      userRoles: { select: { role: { select: { name: true } }, departmentId: true } },
    },
  });
  const roles = creator?.userRoles ?? [];

  if (roles.some((r) => r.role.name === 'SUPER_ADMIN')) return 'SUPER_ADMIN';
  if (
    roles.some(
      (r) =>
        r.role.name === 'DEPT_ADMIN' &&
        (r.departmentId === null || r.departmentId === event.departmentId),
    )
  ) {
    return 'HOD';
  }
  return 'FACULTY';
}

function submitTargetForAuthority(authority) {
  if (authority === 'SUPER_ADMIN') return 'APPROVED';
  if (authority === 'HOD') return 'PENDING_SUPER_ADMIN_APPROVAL';
  return 'PENDING_HOD_APPROVAL';
}

/** Approval-history metadata for a transition row. */
function approvalHistoryMeta(action) {
  if (!APPROVAL_ACTIONS.includes(action)) return {};
  const stage = action === 'hod_approve' || action === 'hod_reject' ? 'HOD' : 'SUPER_ADMIN';
  return {
    stage,
    reviewerAuthority: stage,
    decision: action.includes('reject') ? 'REJECTED' : 'APPROVED',
  };
}

/** Recipients who should be told an event awaits their approval. */
async function resolveApproverRecipients(prisma, event, targetStatus) {
  const stage = targetStatus === 'PENDING_HOD_APPROVAL' ? 'HOD' : 'SUPER_ADMIN';
  if (targetStatus === 'APPROVED') return { stage, userIds: [] };

  const roleName = stage === 'HOD' ? 'DEPT_ADMIN' : 'SUPER_ADMIN';
  const rows = await prisma.userRole.findMany({
    where: {
      role: { name: roleName },
      ...(stage === 'HOD'
        ? { OR: [{ departmentId: event.departmentId }, { departmentId: null }] }
        : {}),
    },
    select: { userId: true },
  });

  const userIds = [...new Set(rows.map((r) => r.userId))].filter(
    (id) => id !== event.createdById,
  );
  return { stage, userIds };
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

  if (input.venueId) await assertVenueUsable(prisma, input.venueId);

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
  if (input.venueId) await assertVenueUsable(prisma, input.venueId);
  if (input.departmentId && input.departmentId !== before.departmentId) {
    throw new ForbiddenError('Cannot move an event to another department');
  }

  const data = { ...input };
  if (input.title && input.title !== before.title) {
    data.slug = await uniqueSlug(prisma, input.title, id);
  }

  // A critical change after approval re-opens approval instead of silently
  // keeping an approved/published event whose substance changed.
  const changedCritical = CRITICAL_EVENT_FIELDS.filter(
    (field) => input[field] !== undefined && String(input[field]) !== String(before[field]),
  );
  const authority = await resolveCreatorAuthority(prisma, before);
  const requiresReapproval =
    changedCritical.length > 0 &&
    ['APPROVED', 'PUBLISHED'].includes(before.status) &&
    authority !== 'SUPER_ADMIN';
  const reapprovalTarget =
    authority === 'HOD' ? 'PENDING_SUPER_ADMIN_APPROVAL' : 'PENDING_HOD_APPROVAL';

  if (requiresReapproval) {
    data.status = reapprovalTarget;
    data.approvedById = null;
    data.approvedAt = null;
    if (before.status === 'PUBLISHED') data.publishedAt = null;
  }

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.update({ where: { id }, data, select: ADMIN_SELECT });

    if (requiresReapproval) {
      await tx.eventStatusHistory.create({
        data: {
          eventId: id,
          fromStatus: before.status,
          toStatus: reapprovalTarget,
          actorId: principal.userId,
          reason: `Reapproval required: ${changedCritical.join(', ')} changed`,
          decision: 'REAPPROVAL_REQUIRED',
        },
      });
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: requiresReapproval ? 'event.reapproval_required' : 'event.update',
        targetType: 'event',
        targetId: id,
        before: { title: before.title, status: before.status },
        after: {
          title: event.title,
          status: event.status,
          ...(requiresReapproval ? { changedCritical, reapprovalTarget } : {}),
        },
        ip,
      },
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

  // No one may approve or reject their own event — including a Super Admin.
  if (APPROVAL_ACTIONS.includes(action) && before.createdById === principal.userId) {
    throw new ForbiddenError('You cannot approve or reject your own event', 'self_approval_forbidden');
  }

  if (action === 'complete' && new Date(before.endAt).getTime() > Date.now()) {
    throw new UnprocessableError('Cannot complete an event that has not ended', 'event_not_ended');
  }

  if (action === 'publish') {
    // Required public fields must be present before publication. A location is
    // satisfied by EITHER a free-text venue or a managed, approved room. If a
    // room is referenced but its booking is still only PENDING, publishing is
    // blocked so the apps never advertise an unconfirmed room.
    const hasFreeTextVenue = Boolean(before.venue);
    const hasManagedVenue = Boolean(before.venueId);
    if (!before.title || !before.description || (!hasFreeTextVenue && !hasManagedVenue)) {
      throw new UnprocessableError('Event is missing required public fields', 'event_incomplete');
    }
    if (hasManagedVenue) {
      const approved = await prisma.venueAllocation.findFirst({
        where: { eventId: id, venueId: before.venueId, status: 'APPROVED' },
        select: { id: true },
      });
      if (!approved) {
        throw new UnprocessableError(
          'The requested venue has not been approved yet',
          'venue_not_approved',
        );
      }
    }
    if (new Date(before.endAt).getTime() <= Date.now()) {
      throw new UnprocessableError('Cannot publish an event whose end time has passed', 'event_window_invalid');
    }
  }

  // Submission target depends on the creator's authority; every other action
  // has a fixed target in the transition table.
  const authority =
    action === 'submit' || APPROVAL_ACTIONS.includes(action)
      ? await resolveCreatorAuthority(prisma, before)
      : null;
  const to = action === 'submit' ? submitTargetForAuthority(authority) : nextStatus(action);
  const historyMeta = approvalHistoryMeta(action);

  const data = { status: to };
  const autoApproved = action === 'approve' || (action === 'submit' && to === 'APPROVED');
  if (autoApproved) {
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
        ...historyMeta,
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
        after: { status: to, reason, revokedTickets, ...historyMeta },
        ip,
      },
      tx,
    );

    // Recipients for the cancellation notice, resolved inside the transaction.
    const cancelRecipients =
      action === 'cancel'
        ? await tx.registration.findMany({
            where: { eventId: id },
            select: { userId: true },
            distinct: ['userId'],
          })
        : [];

    const approval =
      action === 'submit' && to !== 'APPROVED'
        ? await resolveApproverRecipients(tx, before, to)
        : { stage: null, userIds: [] };

    return {
      event: toResponse(event, { admin: true }),
      recipients: cancelRecipients.map((r) => r.userId),
      approval,
      creatorId: before.createdById,
      eventTitle: before.title,
    };
  });

  // Notify AFTER commit (fire-and-forget, never affects the transition).
  if (action === 'cancel' && result.recipients.length > 0) {
    notifyEventUpdate(result.recipients, {
      eventId: id,
      eventTitle: result.eventTitle,
      message: 'this event has been cancelled',
    }).catch(() => {});
  }

  if (result.approval.userIds.length > 0) {
    notifyEventApprovalRequest(result.approval.userIds, {
      eventId: id,
      eventTitle: result.eventTitle,
      stage: result.approval.stage,
    }).catch(() => {});
  }

  if (APPROVAL_ACTIONS.includes(action) && result.creatorId !== principal.userId) {
    notifyEventApprovalDecision(result.creatorId, {
      eventId: id,
      eventTitle: result.eventTitle,
      status: to,
      stage: historyMeta.stage,
      reason,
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
