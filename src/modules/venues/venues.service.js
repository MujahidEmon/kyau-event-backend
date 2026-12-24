import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { canAtAnyScope } from '../access-control/access-control.service.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { notifyEventUpdate } from '../notifications/notifications.service.js';
import {
  canAllocationTransition,
  nextAllocationStatus,
} from './venues.constants.js';

/**
 * Venues and room allocation (PROJECT_CONTEXT §5.4).
 *
 * Workflow:
 *   1. A Super Admin maintains the Venue catalogue (venue:manage).
 *   2. A Head of Department (DEPT_ADMIN, `venue:request`) asks to book a room for
 *      an event owned by their department.
 *   3. A Super Admin approves or rejects the request (`venue:approve`).
 *   4. Only APPROVED allocations mean the room is booked; the event detail and
 *      venue listings then report it as booked.
 *
 * Concurrency: overlapping APPROVED bookings of the same room are prevented at
 * the database level by a PostgreSQL exclusion constraint (`venue_allocations_no_overlap`).
 * The service still pre-checks to produce a clean 409 before touching the DB.
 */

const VENUE_SORTABLE = ['name', 'capacity', 'createdAt'];

// A function, not a constant: "upcoming" must mean now, not server start-up.
const venueSelect = () => ({
  id: true,
  name: true,
  location: true,
  capacity: true,
  description: true,
  departmentId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, name: true, code: true } },
  // The nearest upcoming APPROVED booking, used to render the "booked" badge in
  // both clients without a second request.
  allocations: {
    where: { status: 'APPROVED', endAt: { gte: new Date() } },
    orderBy: { startAt: 'asc' },
    take: 1,
    select: {
      id: true,
      startAt: true,
      endAt: true,
      event: { select: { id: true, title: true, slug: true } },
    },
  },
});

/**
 * Project a venue row into its API shape, deriving the live "is this room
 * booked right now / next" flags the mobile and web clients both render.
 */
function serializeVenue(venue, now = new Date()) {
  const next = venue.allocations?.[0] ?? null;
  const ongoing =
    next !== null && next.startAt.getTime() <= now.getTime() && next.endAt.getTime() > now.getTime();

  return {
    id: venue.id,
    name: venue.name,
    location: venue.location,
    capacity: venue.capacity,
    description: venue.description,
    departmentId: venue.departmentId,
    status: venue.status,
    department: venue.department,
    createdAt: venue.createdAt,
    updatedAt: venue.updatedAt,
    // Booking state derived from approved allocations only.
    booked: ongoing,
    nextBooking: next
      ? {
          allocationId: next.id,
          eventId: next.event.id,
          eventTitle: next.event.title,
          eventSlug: next.event.slug,
          startAt: next.startAt,
          endAt: next.endAt,
          ongoing,
        }
      : null,
  };
}

const ALLOCATION_SELECT = {
  id: true,
  venueId: true,
  eventId: true,
  departmentId: true,
  status: true,
  startAt: true,
  endAt: true,
  purpose: true,
  reviewNote: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
  venue: { select: { id: true, name: true, location: true, capacity: true } },
  event: { select: { id: true, title: true, slug: true, startAt: true, endAt: true, departmentId: true } },
  requestedBy: { select: { id: true, fullName: true } },
  reviewedBy: { select: { id: true, fullName: true } },
};

// ---------------------------------------------------------------------------
// Venue catalogue
// ---------------------------------------------------------------------------

export async function listVenues(query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const orderBy = buildOrderBy(query.sort, VENUE_SORTABLE, { defaultSort: 'name' }) ?? [{ name: 'asc' }];

  const where = {};
  if (query.status) where.status = query.status;
  if (query.departmentId) {
    // "departmentId=<id>" should include that department's rooms AND the
    // university-wide rooms (departmentId = null), because those are usable by
    // every department.
    where.OR = [{ departmentId: query.departmentId }, { departmentId: null }];
  }
  if (query.q) where.name = { contains: query.q, mode: 'insensitive' };

  // Availability filter: exclude rooms with an APPROVED booking overlapping the
  // requested window. Expressed as a NOT-EXISTS on the allocations relation.
  if (query.availableFrom && query.availableTo) {
    if (query.availableTo.getTime() <= query.availableFrom.getTime()) {
      throw new UnprocessableError('availableTo must be after availableFrom', 'invalid_availability_window');
    }
    where.NOT = {
      allocations: {
        some: {
          status: 'APPROVED',
          startAt: { lt: query.availableTo },
          endAt: { gt: query.availableFrom },
        },
      },
    };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.venue.count({ where }),
    prisma.venue.findMany({ where, orderBy, skip, take, select: venueSelect() }),
  ]);

  const now = new Date();
  return { data: rows.map((row) => serializeVenue(row, now)), meta: buildPaginationMeta({ page, limit, total }) };
}

export async function getVenue(id) {
  const prisma = getPrisma();
  const venue = await prisma.venue.findUnique({ where: { id }, select: venueSelect() });
  if (!venue) throw new NotFoundError('Venue not found');
  return serializeVenue(venue);
}

/**
 * Venue detail plus its upcoming approved bookings, so a client can render a
 * simple calendar / "booked" indicator.
 *
 * People who create events also see who holds each booking, so they can sort out
 * a clash. Everyone else (students can read venues) gets the booking only.
 */
export async function getVenueSchedule(id, { from = new Date(), to } = {}, principal = null) {
  const prisma = getPrisma();
  const venue = await prisma.venue.findUnique({ where: { id }, select: venueSelect() });
  if (!venue) throw new NotFoundError('Venue not found');

  const where = {
    venueId: id,
    status: 'APPROVED',
    endAt: { gte: from },
  };
  if (to) where.startAt = { lte: to };

  const bookings = await prisma.venueAllocation.findMany({
    where,
    orderBy: { startAt: 'asc' },
    select: {
      id: true,
      eventId: true,
      startAt: true,
      endAt: true,
      purpose: true,
      event: {
        select: {
          id: true,
          title: true,
          slug: true,
          department: { select: { code: true } },
          createdBy: { select: { fullName: true, department: { select: { code: true } } } },
        },
      },
    },
  });

  const showBooker = canAtAnyScope(principal, ['event:create', 'event:update'], { mode: 'any' });
  return {
    venue,
    bookings: bookings.map(({ event: { department, createdBy, ...event }, ...booking }) => ({
      ...booking,
      event,
      ...(showBooker
        ? {
            bookedBy: {
              name: createdBy.fullName,
              department: department?.code ?? createdBy.department?.code ?? null,
            },
          }
        : {}),
    })),
  };
}

/**
 * Is a venue free for [from, to)? Returns the conflicting approved booking, if
 * any, so a client can show "already booked 9:00–13:00" rather than just "no".
 */
export async function checkAvailability(venueId, from, to) {
  const prisma = getPrisma();
  if (to.getTime() <= from.getTime()) {
    throw new UnprocessableError('to must be after from', 'invalid_availability_window');
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { id: true, name: true, status: true },
  });
  if (!venue) throw new NotFoundError('Venue not found');

  if (venue.status !== 'ACTIVE') {
    return { venueId, available: false, reason: 'venue_inactive', conflict: null };
  }

  const conflict = await findOverlap(prisma, { venueId, startAt: from, endAt: to });
  return {
    venueId,
    available: !conflict,
    reason: conflict ? 'time_conflict' : null,
    conflict: conflict
      ? {
          allocationId: conflict.id,
          eventId: conflict.event.id,
          eventTitle: conflict.event.title,
          startAt: conflict.startAt,
          endAt: conflict.endAt,
        }
      : null,
  };
}

async function assertDepartmentExists(prisma, departmentId) {
  if (!departmentId) return;
  const dept = await prisma.department.findUnique({ where: { id: departmentId }, select: { id: true } });
  if (!dept) throw new NotFoundError('Department not found');
}

export async function createVenue(principal, input, { ip } = {}) {
  const prisma = getPrisma();
  await assertDepartmentExists(prisma, input.departmentId);

  try {
    return await prisma.$transaction(async (tx) => {
      const venue = await tx.venue.create({
        data: {
          name: input.name,
          location: input.location ?? null,
          capacity: input.capacity ?? null,
          description: input.description ?? null,
          departmentId: input.departmentId ?? null,
          status: input.status ?? 'ACTIVE',
          createdById: principal.userId,
        },
        select: venueSelect(),
      });
      await recordAudit(
        {
          actorId: principal.userId,
          action: 'venue.create',
          targetType: 'venue',
          targetId: venue.id,
          after: { name: venue.name, departmentId: venue.departmentId },
          ip,
        },
        tx,
      );
      return serializeVenue(venue);
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('A venue with that name already exists in this scope', 'venue_name_taken');
    }
    throw err;
  }
}

export async function updateVenue(principal, id, input, { ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.venue.findUnique({ where: { id }, select: venueSelect() });
  if (!before) throw new NotFoundError('Venue not found');

  if (input.departmentId !== undefined) {
    await assertDepartmentExists(prisma, input.departmentId);
  }

  if (input.status === 'INACTIVE' && before.status !== 'INACTIVE') {
    const activeBookings = await prisma.venueAllocation.count({
      where: { venueId: id, status: 'APPROVED', endAt: { gte: new Date() } },
    });
    if (activeBookings > 0) {
      throw new ConflictError(
        'This venue has upcoming approved bookings and cannot be deactivated',
        'venue_has_active_bookings',
      );
    }
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const venue = await tx.venue.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.location !== undefined ? { location: input.location } : {}),
          ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
        select: venueSelect(),
      });
      await recordAudit(
        {
          actorId: principal.userId,
          action: 'venue.update',
          targetType: 'venue',
          targetId: id,
          before: { name: before.name, status: before.status, capacity: before.capacity },
          after: { name: venue.name, status: venue.status, capacity: venue.capacity },
          ip,
        },
        tx,
      );
      return serializeVenue(venue);
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('A venue with that name already exists in this scope', 'venue_name_taken');
    }
    throw err;
  }
}

/**
 * Deactivate instead of hard-delete. A venue referenced by events or allocations
 * keeps its history; INACTIVE rooms disappear from the creation picker.
 */
export async function deactivateVenue(principal, id, { ip } = {}) {
  const prisma = getPrisma();
  const venue = await prisma.venue.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
  if (!venue) throw new NotFoundError('Venue not found');
  if (venue.status === 'INACTIVE') return getVenue(id);

  const activeBookings = await prisma.venueAllocation.count({
    where: { venueId: id, status: 'APPROVED', endAt: { gte: new Date() } },
  });
  if (activeBookings > 0) {
    throw new ConflictError(
      'This venue has upcoming approved bookings and cannot be deactivated',
      'venue_has_active_bookings',
    );
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.venue.update({ where: { id }, data: { status: 'INACTIVE' }, select: venueSelect() });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'venue.deactivate',
        targetType: 'venue',
        targetId: id,
        before: { status: venue.status },
        after: { status: 'INACTIVE' },
        ip,
      },
      tx,
    );
    return serializeVenue(updated);
  });
}

// ---------------------------------------------------------------------------
// Automatic venue booking (no approval workflow)
// ---------------------------------------------------------------------------

/**
 * Book (or release) the event's selected managed venue automatically.
 *
 * Simplified workflow: selecting a managed room on an event and getting the
 * event APPROVED is enough to hold the room for the event window. The
 * VenueAllocation row is still maintained (as an APPROVED booking) so venue
 * availability, scheduling and overlap protection keep working.
 */
export async function syncVenueBookingForEvent(
  tx,
  event,
  { actorId = null, note = 'Automatic venue booking' } = {},
) {
  const active = ['APPROVED', 'PUBLISHED'].includes(event.status);
  if (!active || !event.venueId) {
    await releaseEventVenueBookings(tx, event.id, {
      reason: active ? 'Event has no managed venue' : 'Event is not approved',
    });
    return null;
  }

  // A single event holds one room at a time: release any other active bookings.
  await tx.venueAllocation.updateMany({
    where: {
      eventId: event.id,
      status: { in: ['PENDING', 'APPROVED'] },
      venueId: { not: event.venueId },
    },
    data: { status: 'CANCELLED', reviewNote: 'Replaced by the event venue' },
  });

  const venue = await tx.venue.findUnique({
    where: { id: event.venueId },
    select: { id: true, status: true },
  });
  if (!venue) throw new NotFoundError('Venue not found');
  if (venue.status !== 'ACTIVE') {
    throw new UnprocessableError('This venue is inactive and cannot be booked', 'venue_inactive');
  }

  const startAt = new Date(event.startAt);
  const endAt = new Date(event.endAt);

  const existing = await tx.venueAllocation.findFirst({
    where: {
      eventId: event.id,
      venueId: event.venueId,
      status: { in: ['PENDING', 'APPROVED'] },
    },
    select: { id: true, status: true, startAt: true, endAt: true },
  });

  const clash = await tx.venueAllocation.findFirst({
    where: {
      venueId: event.venueId,
      status: 'APPROVED',
      startAt: { lt: endAt },
      endAt: { gt: startAt },
      eventId: { not: event.id },
    },
    select: { id: true, event: { select: { title: true } } },
  });
  if (clash) {
    throw new ConflictError(
      `This venue is already booked for that time range${clash.event?.title ? ` by "${clash.event.title}"` : ''}`,
      'venue_unavailable',
    );
  }

  try {
    if (existing) {
      if (
        existing.status === 'APPROVED' &&
        existing.startAt.getTime() === startAt.getTime() &&
        existing.endAt.getTime() === endAt.getTime()
      ) {
        return existing;
      }
      return await tx.venueAllocation.update({
        where: { id: existing.id },
        data: {
          status: 'APPROVED',
          startAt,
          endAt,
          reviewedById: actorId ?? null,
          reviewedAt: new Date(),
          reviewNote: note,
        },
        select: ALLOCATION_SELECT,
      });
    }

    return await tx.venueAllocation.create({
      data: {
        venueId: event.venueId,
        eventId: event.id,
        departmentId: event.departmentId,
        requestedById: actorId ?? event.createdById,
        status: 'APPROVED',
        startAt,
        endAt,
        purpose: note,
        reviewedById: actorId ?? null,
        reviewedAt: new Date(),
        reviewNote: note,
      },
      select: ALLOCATION_SELECT,
    });
  } catch (err) {
    if (
      err?.code === 'P2002' ||
      err?.code === 'P2004' ||
      /exclusion|conflicting key/i.test(err?.message ?? '')
    ) {
      throw new ConflictError('This venue is already booked for that time range', 'venue_unavailable');
    }
    throw err;
  }
}

/** Cancel active allocations for an event (used when approval is revoked/cancelled). */
export async function releaseEventVenueBookings(tx, eventId, { reason = 'Event not approved' } = {}) {
  const result = await tx.venueAllocation.updateMany({
    where: { eventId, status: { in: ['PENDING', 'APPROVED'] } },
    data: { status: 'CANCELLED', reviewNote: reason },
  });
  return result.count;
}

// ---------------------------------------------------------------------------
// Allocation requests (legacy endpoints retained for compatibility)
// ---------------------------------------------------------------------------

/** Load an event and assert the caller may act on it at department scope. */
async function loadEventForAllocation(prisma, eventId) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      status: true,
      departmentId: true,
      startAt: true,
      endAt: true,
      venueId: true,
    },
  });
  if (!event) throw new NotFoundError('Event not found');
  return event;
}

function assertCanRequestForEvent(principal, event) {
  if (principal.isSuperAdmin) return;
  if (principal.globalPermissions.has('venue:request') || principal.globalPermissions.has('*')) return;

  // Requesting a room is department-scoped: the caller must hold venue:request
  // for the event's own department. An ORGANIZER assignment deliberately does not
  // grant this — the Head of Department raises the request.
  const deptGrant = principal.departmentPermissions.get(event.departmentId);
  if (deptGrant && (deptGrant.has('venue:request') || deptGrant.has('*'))) return;

  throw new ForbiddenError('Only the Head of Department can request a venue for this event');
}

/**
 * Find APPROVED bookings of `venueId` that overlap [startAt, endAt), excluding
 * one allocation id (used when re-checking on approval).
 */
async function findOverlap(prisma, { venueId, startAt, endAt, excludeId = null }) {
  return prisma.venueAllocation.findFirst({
    where: {
      venueId,
      status: 'APPROVED',
      startAt: { lt: endAt },
      endAt: { gt: startAt },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: {
      id: true,
      startAt: true,
      endAt: true,
      event: { select: { id: true, title: true } },
    },
  });
}

export async function listEventAllocations(principal, eventId) {
  const prisma = getPrisma();
  const event = await loadEventForAllocation(prisma, eventId);
  assertCanSeeEvent(principal, event);

  const rows = await prisma.venueAllocation.findMany({
    where: { eventId },
    orderBy: { createdAt: 'desc' },
    select: ALLOCATION_SELECT,
  });
  return rows;
}

function assertCanSeeEvent(principal, event) {
  if (principal.isSuperAdmin) return;
  if (
    principal.globalPermissions.has('venue:read_allocations') ||
    principal.globalPermissions.has('venue:request') ||
    principal.globalPermissions.has('event:read_any') ||
    principal.globalPermissions.has('*')
  ) {
    return;
  }
  if (principal.departmentPermissions.has(event.departmentId)) return;
  if (principal.eventPermissions.has(event.id)) return;
  throw new NotFoundError('Event not found');
}

export async function listAllocations(principal, query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);

  const where = {};
  if (query.status) where.status = query.status;
  if (query.venueId) where.venueId = query.venueId;
  if (query.eventId) where.eventId = query.eventId;

  // Scope: a non-super-admin sees only allocations for departments they
  // administer; super admins and global venue readers see everything.
  const globalOversight =
    principal.isSuperAdmin ||
    principal.globalPermissions.has('venue:read_allocations') ||
    principal.globalPermissions.has('venue:approve') ||
    principal.globalPermissions.has('*');
  if (!globalOversight) {
    let deptIds = [...principal.departmentPermissions.keys()];
    if (query.departmentId) {
      if (!deptIds.includes(query.departmentId)) throw new ForbiddenError();
      deptIds = [query.departmentId];
    }
    if (deptIds.length === 0) return { data: [], meta: buildPaginationMeta({ page, limit, total: 0 }) };
    where.departmentId = { in: deptIds };
  } else if (query.departmentId) {
    where.departmentId = query.departmentId;
  }

  const [total, rows] = await prisma.$transaction([
    prisma.venueAllocation.count({ where }),
    prisma.venueAllocation.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take,
      select: ALLOCATION_SELECT,
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function createAllocation(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForAllocation(prisma, eventId);
  assertCanRequestForEvent(principal, event);

  const venue = await prisma.venue.findUnique({ where: { id: input.venueId }, select: venueSelect() });
  if (!venue) throw new NotFoundError('Venue not found');
  if (venue.status !== 'ACTIVE') {
    throw new UnprocessableError('This venue is inactive and cannot be requested', 'venue_inactive');
  }

  // Default the booking window to the event window.
  const startAt = input.startAt ?? event.startAt;
  const endAt = input.endAt ?? event.endAt;
  if (endAt.getTime() <= startAt.getTime()) {
    throw new UnprocessableError('endAt must be after startAt', 'invalid_booking_window');
  }

  // A room may not be requested for an event that is already over/cancelled.
  if (event.status === 'CANCELLED' || event.status === 'ARCHIVED') {
    throw new ConflictError(`Cannot request a venue for an event in ${event.status} status`, 'invalid_transition');
  }

  // This event already has a live request for this room. Checked before the
  // overlap test so the caller gets the precise reason.
  const existing = await prisma.venueAllocation.findFirst({
    where: { eventId: event.id, venueId: venue.id, status: { in: ['PENDING', 'APPROVED'] } },
    select: { id: true, status: true },
  });
  if (existing) {
    throw new ConflictError(
      `This event already has a ${existing.status.toLowerCase()} request for that venue`,
      'allocation_duplicate',
    );
  }

  // Friendly pre-check. The exclusion constraint remains the real guard.
  const clash = await findOverlap(prisma, { venueId: venue.id, startAt, endAt });
  if (clash) {
    throw new ConflictError(
      'This venue is already booked for that time range',
      'venue_unavailable',
    );
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const allocation = await tx.venueAllocation.create({
        data: {
          venueId: venue.id,
          eventId: event.id,
          departmentId: event.departmentId,
          requestedById: principal.userId,
          status: 'PENDING',
          startAt,
          endAt,
          purpose: input.purpose ?? null,
        },
        select: ALLOCATION_SELECT,
      });
      await recordAudit(
        {
          actorId: principal.userId,
          action: 'venue.allocation.request',
          targetType: 'event',
          targetId: event.id,
          after: { allocationId: allocation.id, venueId: venue.id, status: 'PENDING' },
          ip,
        },
        tx,
      );
      return allocation;
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError(
        'This event already has a pending or approved request for that venue',
        'allocation_duplicate',
      );
    }
    if (err?.code === 'P2004' || /exclusion|conflicting key/i.test(err?.message ?? '')) {
      throw new ConflictError('This venue is already booked for that time range', 'venue_unavailable');
    }
    throw err;
  }
}

/**
 * Approve or reject a pending request, or cancel an existing one.
 * Approval is restricted to `venue:approve` (Super Admin by default).
 */
export async function reviewAllocation(principal, allocationId, action, input, { ip } = {}) {
  const prisma = getPrisma();

  const allocation = await prisma.venueAllocation.findUnique({
    where: { id: allocationId },
    select: {
      id: true,
      venueId: true,
      eventId: true,
      departmentId: true,
      status: true,
      startAt: true,
      endAt: true,
      requestedById: true,
    },
  });
  if (!allocation) throw new NotFoundError('Allocation request not found');

  if (!canAllocationTransition(action, allocation.status)) {
    throw new ConflictError(
      `Cannot ${action} an allocation in ${allocation.status} status`,
      'invalid_transition',
    );
  }

  // Only Super Admin (in practice) holds venue:approve. This is checked at the
  // route, but re-asserted here for defence in depth.
  if ((action === 'approve' || action === 'reject') && !canApprove(principal)) {
    throw new ForbiddenError('Only a Super Admin can review venue requests');
  }

  const to = nextAllocationStatus(action);
  const reviewed = action === 'approve' || action === 'reject';

  const result = await prisma.$transaction(async (tx) => {
    // On approval, re-check that the venue is still active and that the window
    // is free inside the transaction.
    if (action === 'approve') {
      const venue = await tx.venue.findUnique({
        where: { id: allocation.venueId },
        select: { id: true, status: true },
      });
      if (!venue) throw new NotFoundError('Venue not found');
      if (venue.status !== 'ACTIVE') {
        throw new UnprocessableError('This venue is inactive and cannot be approved', 'venue_inactive');
      }

      const clash = await findOverlap(tx, {
        venueId: allocation.venueId,
        startAt: allocation.startAt,
        endAt: allocation.endAt,
        excludeId: allocation.id,
      });
      if (clash) {
        throw new ConflictError(
          'This venue is already booked for that time range',
          'venue_unavailable',
        );
      }
    }

    let updated;
    try {
      updated = await tx.venueAllocation.update({
        where: { id: allocationId },
        data: {
          status: to,
          ...(reviewed
            ? { reviewedById: principal.userId, reviewedAt: new Date(), reviewNote: input.note ?? null }
            : {}),
        },
        select: ALLOCATION_SELECT,
      });

      // On approval, set the event's primary venue reference so public event
      // detail and the picker reflect the allocated room automatically, and
      // cancel any other active request for the same event (one room at a time).
      if (action === 'approve') {
        await tx.venueAllocation.updateMany({
          where: {
            eventId: allocation.eventId,
            id: { not: allocationId },
            status: { in: ['APPROVED', 'PENDING'] },
          },
          data: { status: 'CANCELLED', reviewNote: 'Replaced by approved allocation' },
        });
        await tx.event.update({ where: { id: allocation.eventId }, data: { venueId: allocation.venueId } });
      }
    } catch (err) {
      if (err?.code === 'P2004' || /exclusion|conflicting key/i.test(err?.message ?? '')) {
        throw new ConflictError('This venue is already booked for that time range', 'venue_unavailable');
      }
      throw err;
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: `venue.allocation.${action}`,
        targetType: 'event',
        targetId: allocation.eventId,
        before: { allocationId, status: allocation.status },
        after: { allocationId, status: to, note: input.note ?? null },
        ip,
      },
      tx,
    );

    // Notify the requester once the decision is committed. The event title is
    // read inside the transaction so the message is accurate.
    const event = await tx.event.findUnique({
      where: { id: allocation.eventId },
      select: { title: true },
    });

    return { allocation: updated, eventTitle: event?.title ?? 'your event', requesterId: allocation.requestedById };
  });

  // Fire-and-forget; delivery failure never rolls back an approval.
  if (action === 'approve' || action === 'reject') {
    notifyEventUpdate([result.requesterId], {
      eventId: allocation.eventId,
      eventTitle: result.eventTitle,
      message:
        action === 'approve'
          ? 'your venue request has been approved'
          : 'your venue request has been rejected',
    }).catch(() => {});
  }

  return result.allocation;
}

function canApprove(principal) {
  if (principal.isSuperAdmin) return true;
  // A global grant only — approval is institution-level, never department-west.
  return principal.globalPermissions.has('venue:approve') || principal.globalPermissions.has('*');
}

/** Cancel a request. The requester (HoD) or a Super Admin may cancel. */
export async function cancelAllocation(principal, allocationId, input, { ip } = {}) {
  const prisma = getPrisma();
  const allocation = await prisma.venueAllocation.findUnique({
    where: { id: allocationId },
    select: { id: true, eventId: true, departmentId: true, status: true, requestedById: true, venueId: true },
  });
  if (!allocation) throw new NotFoundError('Allocation request not found');

  if (!canAllocationTransition('cancel', allocation.status)) {
    throw new ConflictError(
      `Cannot cancel an allocation in ${allocation.status} status`,
      'invalid_transition',
    );
  }

  if (!principal.isSuperAdmin) {
    const deptGrant = principal.departmentPermissions.get(allocation.departmentId);
    const canCancelDept = deptGrant && (deptGrant.has('venue:cancel') || deptGrant.has('*'));
    if (!canCancelDept) {
      throw new ForbiddenError('You cannot cancel this venue request');
    }
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.venueAllocation.update({
      where: { id: allocationId },
      data: { status: 'CANCELLED', reviewNote: input.reason ?? null },
      select: ALLOCATION_SELECT,
    });

    // If this was the event's primary venue, point the event at another
    // remaining approved allocation (or clear it) so `event.venueId` never
    // references a cancelled allocation.
    if (allocation.status === 'APPROVED') {
      const event = await tx.event.findUnique({
        where: { id: allocation.eventId },
        select: { venueId: true },
      });
      if (event?.venueId === allocation.venueId) {
        const remaining = await tx.venueAllocation.findFirst({
          where: { eventId: allocation.eventId, status: 'APPROVED' },
          select: { venueId: true },
          orderBy: [{ reviewedAt: 'desc' }, { createdAt: 'desc' }],
        });
        await tx.event.update({
          where: { id: allocation.eventId },
          data: { venueId: remaining?.venueId ?? null },
        });
      }
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'venue.allocation.cancel',
        targetType: 'event',
        targetId: allocation.eventId,
        before: { allocationId, status: allocation.status },
        after: { allocationId, status: 'CANCELLED' },
        ip,
      },
      tx,
    );

    return updated;
  });
}
