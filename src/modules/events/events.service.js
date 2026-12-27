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
  notifyEventPublished,
  notifyScheduleChanged,
  scheduleOf,
} from '../notifications/event-notices.service.js';
import {
  canTransition,
  nextStatus,
  deriveEventState,
  EDITABLE_STATUSES,
  APPROVAL_ACTIONS,
  CRITICAL_EVENT_FIELDS,
} from './events.constants.js';
import {
  releaseEventVenueBookings,
  syncVenueBookingForEvent,
} from '../venues/venues.service.js';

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
  facultyRegistrationEnabled: true,
  studentsMustRegister: true,
  attendanceMandatory: true,
  publishedAt: true,
  coverMediaId: true,
  contactEmail: true,
  contactPhone: true,
  // Public payment policy. Receiver accounts/methods stay in the authenticated
  // payment-configuration endpoint, available to registered participants.
  paymentConfig: {
    select: {
      isPaid: true,
      feeAmount: true,
      currency: true,
      paymentDeadline: true,
      proofRequired: true,
      instructions: true,
    },
  },
  certificateConfig: {
    select: {
      enabled: true,
      title: true,
    },
  },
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
  // There is no waiting list in this version, whatever an older row says.
  return { ...base, allowWaitlist: false, derivedState: deriveEventState(event, now) };
}

/** Compare a patch value with the stored value without false positives. */
function fieldChanged(field, inputValue, beforeValue) {
  if (inputValue === undefined) return false;
  void field;
  if (inputValue instanceof Date || beforeValue instanceof Date) {
    const next = new Date(inputValue).getTime();
    const prev = new Date(beforeValue).getTime();
    if (!Number.isNaN(next) && !Number.isNaN(prev)) return next !== prev;
  }
  if (typeof inputValue === 'number' || typeof beforeValue === 'number') {
    return Number(inputValue) !== Number(beforeValue);
  }
  if (inputValue === null || beforeValue === null || beforeValue === undefined) {
    return (inputValue ?? null) !== (beforeValue ?? null);
  }
  return String(inputValue) !== String(beforeValue);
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

  const globalOk =
    principal.globalPermissions.has(permission) ||
    principal.globalPermissions.has('*') ||
    // A university-wide read grant covers the scoped read keys as well.
    (permission.startsWith('event:read') &&
      (principal.globalPermissions.has('event:read_any') ||
        principal.globalPermissions.has('event:read_dept')));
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
  if (
    principal.globalPermissions.has('event:read_any') ||
    principal.globalPermissions.has('event:read_dept')
  ) {
    return null;
  }
  const deptIds = [...principal.departmentPermissions.keys()];
  const eventIds = [...principal.eventPermissions.keys()];
  if (deptIds.length === 0 && eventIds.length === 0) {
    // A central Admin has event:create but no department/event scope until they
    // create their first event (creation auto-assigns them). An empty list is
    // correct; it must not become a 403.
    if (principal.globalPermissions.has('event:create')) {
      return { deptIds: [], eventIds: [] };
    }
    throw new ForbiddenError();
  }
  return { deptIds, eventIds };
}

/** A global event author with no department-event authority (central Admin). */
function isCentralEventAuthor(principal) {
  return (
    !principal.isSuperAdmin &&
    principal.globalPermissions.has('event:create') &&
    !principal.globalPermissions.has('event:read_dept') &&
    !principal.globalPermissions.has('event:read_any')
  );
}

export async function listPublicEvents(query, principal) {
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
  if (query.endsAfter) where.endAt = { ...(where.endAt ?? {}), gte: query.endsAfter };

  // A DEPARTMENT-only event is visible only to its own department. Anonymous
  // callers and other departments must not discover it (or its detail page).
  const seesAllAudiences =
    principal?.isSuperAdmin ||
    principal?.globalPermissions?.has('*') ||
    principal?.globalPermissions?.has('event:read_any');
  if (!seesAllAudiences) {
    where.AND = [
      principal?.departmentId
        ? {
            OR: [
              { audience: { not: 'DEPARTMENT' } },
              { audience: 'DEPARTMENT', departmentId: principal.departmentId },
            ],
          }
        : { audience: { not: 'DEPARTMENT' } },
    ];
  }
  // "has_capacity" is applied after the query: comparing a column to another
  // column is not expressible in the Prisma filter DSL.
  const onlyAvailable = query.availability === 'has_capacity';
  const now = new Date();

  if (onlyAvailable) {
    // Capacity comparison is column-to-column, which the Prisma filter DSL
    // cannot express. Filter before paginating so `total` and pages stay accurate.
    const rows = await prisma.event.findMany({ where, orderBy, select: PUBLIC_SELECT });
    const filtered = rows.filter((e) => e.registeredCount < e.capacity);
    const paged = filtered.slice(skip, skip + limit);
    return {
      data: paged.map((row) => toResponse(row, { now })),
      meta: buildPaginationMeta({ page, limit, total: filtered.length }),
    };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.event.count({ where }),
    prisma.event.findMany({ where, orderBy, skip, take, select: PUBLIC_SELECT }),
  ]);

  return {
    data: rows.map((row) => toResponse(row, { now })),
    meta: buildPaginationMeta({ page, limit, total }),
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

  // Public visibility allows a published public event to be read. A
  // DEPARTMENT-only event is public only to its own department (staff with an
  // explicit event grant may still read it through assertCanSee below).
  const isPublic = event.status === 'PUBLISHED' && event.visibility === 'PUBLIC';
  if (isPublic) {
    const audienceAllows =
      event.audience !== 'DEPARTMENT' ||
      principal?.isSuperAdmin ||
      principal?.globalPermissions?.has('*') ||
      principal?.globalPermissions?.has('event:read_any') ||
      (principal?.departmentId && principal.departmentId === event.departmentId);
    if (audienceAllows) {
      // Scoped staff still receive the management shape (createdById etc.)
      // even for public events; anonymous/ordinary readers get the public shape.
      let scopedStaff = false;
      if (principal) {
        try {
          assertCanSee(principal, event, 'event:read_assigned');
          scopedStaff = true;
        } catch {
          scopedStaff = false;
        }
      }
      return toResponse(event, { admin: scopedStaff });
    }
  }

  assertCanSee(principal, event, 'event:read_assigned');
  return toResponse(event, { admin: true });
}

export async function getStatusHistory(id, principal, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id }, select: { id: true, departmentId: true, status: true, visibility: true } });
  if (!event) throw new NotFoundError('Event not found');
  // Status history is staff-scoped data: always enforce the caller's scope,
  // even for published public events.
  assertCanSee(principal, event, 'event:read_assigned');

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

async function resolveUserAuthority(prisma, userId, departmentId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      userRoles: { select: { role: { select: { name: true } }, departmentId: true } },
    },
  });
  const roles = user?.userRoles ?? [];

  if (roles.some((r) => r.role.name === 'SUPER_ADMIN')) return 'SUPER_ADMIN';
  if (roles.some((r) => r.role.name === 'ADMIN')) return 'ADMIN';
  if (
    roles.some(
      (r) =>
        r.role.name === 'DEPT_ADMIN' &&
        (r.departmentId === null || r.departmentId === departmentId),
    )
  ) {
    return 'HOD';
  }
  return 'FACULTY';
}

/**
 * Determine the authority of the event's creator, which selects the approval
 * path on submit:
 *   SUPER_ADMIN → auto-approved and published
 *   HOD         → HOD-created, goes straight to final Super-Admin approval
 *   FACULTY     → faculty-created, enters the HOD stage first
 */
async function resolveCreatorAuthority(prisma, event) {
  return resolveUserAuthority(prisma, event.createdById, event.departmentId);
}

/** Is there an active HOD who can act on this department's approval stage? */
async function hasActiveHod(prisma, departmentId) {
  if (!departmentId) return false;
  const count = await prisma.userRole.count({
    where: { departmentId, role: { name: 'DEPT_ADMIN' }, user: { status: 'ACTIVE' } },
  });
  return count > 0;
}

/**
 * First approval stage for a submission or a critical edit. The HOD stage is
 * skipped when nobody can act on it (no owning department, or no active HOD);
 * otherwise the event would wait forever.
 */
async function approvalStageFor(prisma, authority, departmentId) {
  if (authority === 'HOD' || authority === 'ADMIN') return 'PENDING_SUPER_ADMIN_APPROVAL';
  return (await hasActiveHod(prisma, departmentId))
    ? 'PENDING_HOD_APPROVAL'
    : 'PENDING_SUPER_ADMIN_APPROVAL';
}

async function submitTargetForAuthority(prisma, authority, departmentId) {
  if (authority === 'SUPER_ADMIN') return 'PUBLISHED';
  return approvalStageFor(prisma, authority, departmentId);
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
  if (targetStatus === 'APPROVED' || targetStatus === 'PUBLISHED') {
    return { stage, userIds: [] };
  }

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

  // Admin and Super Admin create university-owned events with no owning
  // department. Department events belong to the department's HOD/faculty scope.
  const centralAdminAuthor = isCentralEventAuthor(principal);
  const centralAuthor = centralAdminAuthor || principal.isSuperAdmin;

  if (!centralAuthor) {
    if (!input.departmentId) {
      throw new UnprocessableError(
        'Department is required for department events',
        'department_required',
      );
    }
    // Department scope: a non-super-admin may only create events in a department
    // they hold event:create for.
    const globalGranted =
      principal.globalPermissions.has('event:create') || principal.globalPermissions.has('*');
    const deptGranted = principal.departmentPermissions.get(input.departmentId);
    if (!globalGranted && (!deptGranted || !deptGranted.has('event:create'))) {
      throw new ForbiddenError('You cannot create events for that department');
    }
  }

  if (centralAuthor && input.audience !== 'UNIVERSITY') {
    throw new ForbiddenError('Admin and Super Admin events must be university-wide');
  }

  await assertCategoryActive(prisma, input.categoryId);

  let departmentId = null;
  if (!centralAuthor) {
    const department = await prisma.department.findUnique({
      where: { id: input.departmentId },
      select: { id: true },
    });
    if (!department) throw new NotFoundError('Department not found');
    departmentId = input.departmentId;
  }

  if (input.venueId) await assertVenueUsable(prisma, input.venueId);

  const slug = await uniqueSlug(prisma, input.title);

  return prisma.$transaction(async (tx) => {
    const event = await tx.event.create({
      data: {
        ...input,
        departmentId,
        audience: centralAuthor ? 'UNIVERSITY' : input.audience,
        slug,
        createdById: principal.userId,
        status: 'DRAFT',
      },
      select: ADMIN_SELECT,
    });
    await tx.eventStatusHistory.create({
      data: { eventId: event.id, fromStatus: null, toStatus: 'DRAFT', actorId: principal.userId },
    });

    // The Admin who creates a central event owns its operations. Event-scoped
    // assignment keeps that authority away from every department event.
    if (centralAdminAuthor) {
      await tx.eventAssignment.create({
        data: {
          eventId: event.id,
          userId: principal.userId,
          assignmentType: 'EVENT_ORGANIZER',
          // Preserve the Admin's ability to publish their own central event
          // after Super-Admin approval without widening department-event access.
          permissionsOverride: ['event:publish'],
          assignedById: principal.userId,
        },
      });
    }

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

  // University-owned events (no owning department) stay university-wide.
  if (
    (isCentralEventAuthor(principal) || before.departmentId === null) &&
    input.audience !== undefined &&
    input.audience !== 'UNIVERSITY'
  ) {
    throw new ForbiddenError('University-owned events must be university-wide');
  }

  // Once registrations exist, the event dates are locked because participants
  // signed up for them. Capacity and the registration deadline may still change,
  // but capacity can never drop below the seats already taken (checked below,
  // under the row lock).
  // Only an actual value change counts — round-tripping unchanged form values
  // must remain editable.
  const lockedFields = ['startAt', 'endAt'];
  const attemptsLocked = lockedFields.some((f) => fieldChanged(f, input[f], before[f]));
  if (attemptsLocked && before.registeredCount > 0) {
    throw new UnprocessableError(
      'Cannot change the event dates once registrations exist',
      'event_locked_after_registrations',
    );
  }

  if (input.categoryId) await assertCategoryActive(prisma, input.categoryId);
  if (input.venueId) await assertVenueUsable(prisma, input.venueId);
  if (input.departmentId !== undefined && input.departmentId !== before.departmentId) {
    throw new ForbiddenError('Cannot change event ownership');
  }

  const data = { ...input };
  if (input.title && input.title !== before.title) {
    data.slug = await uniqueSlug(prisma, input.title, id);
  }

  // Validate the effective window after merging the patch with stored values.
  const mergedStart = data.startAt ?? before.startAt;
  const mergedEnd = data.endAt ?? before.endAt;
  const mergedOpen = data.registrationOpenAt ?? before.registrationOpenAt;
  const mergedClose = data.registrationCloseAt ?? before.registrationCloseAt;
  if (new Date(mergedEnd).getTime() <= new Date(mergedStart).getTime()) {
    throw new UnprocessableError('endAt must be after startAt', 'event_window_invalid');
  }
  if (new Date(mergedClose).getTime() > new Date(mergedStart).getTime()) {
    throw new UnprocessableError('registrationCloseAt must be on or before startAt', 'event_window_invalid');
  }
  if (new Date(mergedOpen).getTime() >= new Date(mergedClose).getTime()) {
    throw new UnprocessableError('registrationCloseAt must be after registrationOpenAt', 'event_window_invalid');
  }

  // A critical change after approval re-opens approval instead of silently
  // keeping an approved/published event whose substance changed. The editor's
  // authority decides the next approval stage (Super Admin edits stay live).
  const awaitingFinalApproval = before.status === 'PENDING_SUPER_ADMIN_APPROVAL';
  const reviewedFields = awaitingFinalApproval
    ? [...CRITICAL_EVENT_FIELDS, 'description']
    : CRITICAL_EVENT_FIELDS;
  const changedCritical = reviewedFields.filter((field) =>
    fieldChanged(field, input[field], before[field]),
  );
  const authority = await resolveUserAuthority(prisma, principal.userId, before.departmentId);
  const reapprovalTarget = await approvalStageFor(prisma, authority, before.departmentId);
  // An event waiting for final approval has already been read by the HOD, so a
  // faculty edit there must go back to the HOD as well.
  const requiresReapproval =
    changedCritical.length > 0 &&
    authority !== 'SUPER_ADMIN' &&
    (['APPROVED', 'PUBLISHED'].includes(before.status) ||
      (awaitingFinalApproval && reapprovalTarget === 'PENDING_HOD_APPROVAL'));

  if (requiresReapproval) {
    data.status = reapprovalTarget;
    data.approvedById = null;
    data.approvedAt = null;
    if (before.status === 'PUBLISHED') data.publishedAt = null;
  }

  const updated = await prisma.$transaction(async (tx) => {
    // Registrations take the same lock, so the seat count cannot move meanwhile.
    const [locked] = await tx.$queryRaw`
      SELECT status::text AS status, registered_count FROM events WHERE id = ${id}::uuid FOR UPDATE
    `;
    if (!locked || locked.status !== before.status) {
      throw new ConflictError('The event changed while you were editing; reload and try again', 'event_changed');
    }
    if (input.capacity !== undefined && input.capacity < locked.registered_count) {
      throw new UnprocessableError(
        `Capacity cannot be lower than the ${locked.registered_count} seats already taken`,
        'capacity_below_registrations',
      );
    }
    const event = await tx.event.update({ where: { id }, data, select: ADMIN_SELECT });

    // If a critical edit re-opens approval, release the room until it is
    // approved again (the venue is auto-booked on the next approval). If a
    // Super Admin changes the time/venue while the event stays approved, keep
    // the allocation in sync instead of leaving a stale booking.
    const venueWindowChanged = ['startAt', 'endAt', 'venueId'].some((field) =>
      fieldChanged(field, input[field], before[field]),
    );
    if (requiresReapproval) {
      await releaseEventVenueBookings(tx, id, {
        reason: 'Event re-entered approval after a critical change',
      });
    } else if (
      venueWindowChanged &&
      ['APPROVED', 'PUBLISHED'].includes(event.status)
    ) {
      await syncVenueBookingForEvent(tx, event, {
        actorId: principal.userId,
        note: 'Venue booking updated after event edit',
      });
    }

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
        // The schedule is what participants last saw; publishing again compares with it.
        before: { title: before.title, status: before.status, schedule: scheduleOf(before) },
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

  // Tell the reviewers it is back with them (after commit, never blocking).
  if (requiresReapproval) {
    resolveApproverRecipients(prisma, before, reapprovalTarget)
      .then(({ stage, userIds }) =>
        notifyEventApprovalRequest(userIds, { eventId: id, eventTitle: updated.title, stage }),
      )
      .catch(() => {});
  }
  // Still live after the edit: tell participants now. Otherwise they hear when it
  // is published again (see transitionEvent).
  if (before.status === 'PUBLISHED' && updated.status === 'PUBLISHED') {
    notifyScheduleChanged(updated, scheduleOf(before)).catch(() => {});
  }
  return updated;
}

/**
 * Schedule participants last saw, for an event about to be published.
 * `first` is true when it has never been public before.
 */
async function lastPublicSchedule(tx, eventId) {
  const published = await tx.eventStatusHistory.findFirst({
    where: { eventId, OR: [{ toStatus: 'PUBLISHED' }, { fromStatus: 'PUBLISHED' }] },
    select: { id: true },
  });
  if (!published) return { first: true, schedule: null };
  const edit = await tx.auditLog.findFirst({
    where: {
      targetType: 'event',
      targetId: eventId,
      action: 'event.reapproval_required',
      beforeSummary: { path: ['status'], equals: 'PUBLISHED' },
    },
    orderBy: { createdAt: 'desc' },
    select: { beforeSummary: true },
  });
  return { first: false, schedule: edit?.beforeSummary?.schedule ?? null };
}

/**
 * Apply a lifecycle action. This is the ONLY place event status changes.
 */
export async function transitionEvent(principal, id, action, { reason = null, ip = null } = {}) {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    // Lock the row first, then read and validate the current state so two
    // concurrent transitions cannot both pass validation on stale data.
    await tx.$queryRaw`SELECT id FROM events WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.event.findUnique({ where: { id }, select: ADMIN_SELECT });
    if (!before) throw new NotFoundError('Event not found');

    assertCanSee(principal, before, `event:${action}`);

    // The HOD stage belongs to the department head, not to the global
    // Super-Admin wildcard. A Super Admin may act here only when they also hold
    // the department-scoped DEPT_ADMIN grant for this event's department.
    if (action === 'hod_approve' || action === 'hod_reject') {
      const deptGrants = principal.departmentPermissions?.get(before.departmentId);
      const deptKey = action === 'hod_approve' ? 'event:hod_approve' : 'event:hod_reject';
      const isDepartmentHod = Boolean(deptGrants && (deptGrants.has(deptKey) || deptGrants.has('*')));
      // An event can be left at this stage after the department's HOD leaves. Only
      // then may a Super Admin move it on.
      const superAdminMayStandIn =
        principal.isSuperAdmin && !isDepartmentHod && !(await hasActiveHod(tx, before.departmentId));
      if (!isDepartmentHod && !superAdminMayStandIn) {
        throw new ForbiddenError(
          'Only the department HOD can act on the HOD approval stage',
          'hod_stage_forbidden',
        );
      }
    }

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

    // Submission target depends on the creator's authority; every other action
    // has a fixed target in the transition table.
    const authority =
      action === 'submit' || APPROVAL_ACTIONS.includes(action)
        ? await resolveCreatorAuthority(tx, before)
        : null;
    const to = action === 'submit' ? await submitTargetForAuthority(tx, authority, before.departmentId) : nextStatus(action);
    const historyMeta = approvalHistoryMeta(action);

    // Final approval publishes directly, so it must satisfy the same public
    // readiness checks as an explicit publish.
    if (action === 'publish' || to === 'PUBLISHED') {
      const hasFreeTextVenue = Boolean(before.venue);
      const hasManagedVenue = Boolean(before.venueId);
      if (!before.title || !before.description || (!hasFreeTextVenue && !hasManagedVenue)) {
        throw new UnprocessableError('Event is missing required public fields', 'event_incomplete');
      }
      if (new Date(before.endAt).getTime() <= Date.now()) {
        throw new UnprocessableError('Cannot publish an event whose end time has passed', 'event_window_invalid');
      }
    }

    const data = { status: to };
    const autoApproved = action === 'approve' || (action === 'submit' && to === 'PUBLISHED');
    if (autoApproved) {
      data.approvedById = principal.userId;
      data.approvedAt = new Date();
    }
    if (to === 'PUBLISHED') data.publishedAt = new Date();
    if (action === 'cancel') data.registeredCount = 0;

    let cancelledRegistrations = [];
    if (action === 'cancel') {
      cancelledRegistrations = await tx.registration.findMany({
        where: {
          eventId: id,
          status: { in: ['PENDING', 'APPROVED', 'CONFIRMED', 'WAITLISTED'] },
        },
        select: { id: true, status: true, userId: true },
      });
    }

    // Read before this transition adds its own history row.
    const lastPublic = to === 'PUBLISHED' ? await lastPublicSchedule(tx, id) : null;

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

    // Managed venue booking follows the event lifecycle automatically:
    // approved/published events hold their room; cancelled or unapproved events
    // release it.
    if (['APPROVED', 'PUBLISHED'].includes(to)) {
      await syncVenueBookingForEvent(tx, event, { actorId: principal.userId });
    } else if (action === 'cancel') {
      await releaseEventVenueBookings(tx, id, { reason: 'Event cancelled' });
    }

    // STATE-TRANSITIONS §1.3 E-6: cancelling an event must invalidate tickets,
    // otherwise a cancelled event still accepts QR check-in.
    let revokedTickets = 0;
    if (action === 'cancel') {
      revokedTickets = await revokeEventTickets(tx, id, {
        actorId: principal.userId,
        reason: reason ?? 'event_cancelled',
      });
      if (cancelledRegistrations.length > 0) {
        await tx.registration.updateMany({
          where: { id: { in: cancelledRegistrations.map((r) => r.id) } },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        });
        await tx.registrationStatusHistory.createMany({
          data: cancelledRegistrations.map((r) => ({
            registrationId: r.id,
            fromStatus: r.status,
            toStatus: 'CANCELLED',
            actorId: principal.userId,
            reason: reason ?? 'Event cancelled',
          })),
        });
      }
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: `event.${action}`,
        targetType: 'event',
        targetId: id,
        before: { status: before.status },
        after: {
          status: to,
          reason,
          revokedTickets,
          cancelledRegistrations: cancelledRegistrations.length,
          ...historyMeta,
        },
        ip,
      },
      tx,
    );

    // Recipients for the cancellation notice, resolved inside the transaction.
    const cancelRecipients =
      action === 'cancel'
        ? [...new Set(cancelledRegistrations.map((r) => r.userId))].map((userId) => ({ userId }))
        : [];

    const approval =
      action === 'submit' && !['APPROVED', 'PUBLISHED'].includes(to)
        ? await resolveApproverRecipients(tx, before, to)
        : { stage: null, userIds: [] };

    return {
      event: toResponse(event, { admin: true }),
      recipients: cancelRecipients.map((r) => r.userId),
      approval,
      creatorId: before.createdById,
      eventTitle: before.title,
      to,
      stage: historyMeta.stage,
      lastPublic,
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

  if (result.lastPublic?.first) {
    notifyEventPublished(result.event).catch(() => {});
  } else if (result.lastPublic) {
    notifyScheduleChanged(result.event, result.lastPublic.schedule).catch(() => {});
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
      status: result.to,
      stage: result.stage,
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

  // The deadline may be moved at any time; the opening time is history once
  // somebody has registered.
  if (
    before.registeredCount > 0 &&
    new Date(openAt).getTime() !== new Date(before.registrationOpenAt).getTime()
  ) {
    throw new UnprocessableError(
      'Cannot change when registration opened once registrations exist',
      'event_locked_after_registrations',
    );
  }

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
