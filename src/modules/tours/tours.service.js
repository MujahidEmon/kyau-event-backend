import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';

/**
 * Department-tour foundation.
 *
 * IMPORTANT: a tour is an *extension* of an existing event. Registration,
 * payment configuration, ticketing and attendance are all reused from the
 * shared event modules — nothing here duplicates them. This module only stores
 * tour-specific data (destination, itinerary, consent flag, supervisor,
 * groups/vehicles).
 *
 * Post-MVP (see PROJECT_CONTEXT §11.2 and docs): per-participant bus/seat
 * allocation, group membership assignment, and multiple supervisors.
 */

/** Only events whose category is "Department Tour" may carry tour details. */
async function assertTourEvent(prisma, eventId) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      departmentId: true,
      status: true,
      visibility: true,
      audience: true,
      category: { select: { slug: true } },
    },
  });
  if (!event) throw new NotFoundError('Event not found');
  if (event.category.slug !== 'department-tour') {
    throw new UnprocessableError(
      'Tour details apply only to events in the "Department Tour" category',
      'not_a_tour_event',
    );
  }
  return event;
}

function canManage(principal, event) {
  if (principal.isSuperAdmin) return true;
  if (principal.globalPermissions.has('event:update') || principal.globalPermissions.has('*')) return true;
  const ev = principal.eventPermissions.get(event.id);
  if (ev && (ev.has('event:update') || ev.has('*'))) return true;
  const dept = principal.departmentPermissions.get(event.departmentId);
  return Boolean(dept && (dept.has('event:update') || dept.has('*')));
}

function assertCanManage(principal, event) {
  if (!canManage(principal, event)) throw new ForbiddenError('You cannot manage tour details for this event');
}

const TOUR_SELECT = {
  id: true,
  eventId: true,
  destination: true,
  description: true,
  consentRequired: true,
  supervisorName: true,
  supervisorContact: true,
  createdAt: true,
  items: { orderBy: { orderIndex: 'asc' }, select: { id: true, activity: true, location: true, startAt: true, orderIndex: true } },
  groups: { select: { id: true, name: true, capacity: true, vehicleInfo: true } },
};

function serializeTour(tour) {
  return {
    id: tour.id,
    eventId: tour.eventId,
    destination: tour.destination,
    description: tour.description,
    consentRequired: tour.consentRequired,
    supervisor: tour.supervisorName
      ? { name: tour.supervisorName, contact: tour.supervisorContact }
      : null,
    itinerary: tour.items ?? [],
    groups: tour.groups ?? [],
    // Tour dates are the event's dates; surfaced here for client convenience.
    note: 'Tour dates, registration, payment and attendance come from the parent event.',
  };
}

export async function getTour(principal, eventId) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);

  const tour = await prisma.tourDetails.findUnique({ where: { eventId }, select: TOUR_SELECT });
  if (!tour) throw new NotFoundError('Tour details not found');

  // Supervisor contact is operational data: managers, or an authenticated
  // caller with at least read access to the event, may view it.
  if (!principal.isSuperAdmin && !canManage(principal, event)) {
    const ev = principal.eventPermissions.get(eventId);
    const dept = principal.departmentPermissions.get(event.departmentId);
    const globalRead =
      principal.globalPermissions.has('event:read_any') ||
      principal.globalPermissions.has('event:read_dept') ||
      principal.globalPermissions.has('event:read_assigned') ||
      principal.globalPermissions.has('*');
    let canRead =
      globalRead ||
      (ev && (ev.has('event:read_assigned') || ev.has('*'))) ||
      (dept && (dept.has('event:read_dept') || dept.has('*')));
    if (!canRead && event.status === 'PUBLISHED' && event.visibility === 'PUBLIC') {
      canRead =
        event.audience !== 'DEPARTMENT' ||
        Boolean(principal.departmentId && principal.departmentId === event.departmentId);
    }
    if (!canRead) {
      // Registered participants can view the tour plan for their event.
      const registration = await prisma.registration.findFirst({
        where: { eventId, userId: principal.userId },
        select: { id: true },
      });
      canRead = Boolean(registration);
    }
    if (!canRead) throw new NotFoundError('Tour details not found');
  }
  return serializeTour(tour);
}

/** Create or replace the tour details for an event (upsert). */
export async function upsertTour(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);
  assertCanManage(principal, event);

  return prisma.$transaction(async (tx) => {
    const data = {
      destination: input.destination,
      description: input.description ?? null,
      consentRequired: input.consentRequired,
      supervisorName: input.supervisorName ?? null,
      supervisorContact: input.supervisorContact ?? null,
    };
    const tour = await tx.tourDetails.upsert({
      where: { eventId },
      update: data,
      create: { eventId, ...data },
      select: TOUR_SELECT,
    });
    await recordAudit(
      { actorId: principal.userId, action: 'tour.upsert', targetType: 'event', targetId: eventId, after: { destination: tour.destination }, ip },
      tx,
    );
    return serializeTour(tour);
  });
}

// ---------------------------------------------------------------------------
// Itinerary
// ---------------------------------------------------------------------------

export async function addItineraryItem(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);
  assertCanManage(principal, event);

  const tour = await prisma.tourDetails.findUnique({ where: { eventId }, select: { id: true } });
  if (!tour) throw new NotFoundError('Create the tour details first');

  return prisma.$transaction(async (tx) => {
    const item = await tx.tourItineraryItem.create({
      data: {
        tourId: tour.id,
        activity: input.activity,
        location: input.location ?? null,
        startAt: input.startAt ?? null,
        orderIndex: input.orderIndex,
      },
      select: { id: true, activity: true, location: true, startAt: true, orderIndex: true },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'tour.itinerary.add', targetType: 'event', targetId: eventId, after: { itemId: item.id }, ip },
      tx,
    );
    return item;
  });
}

export async function removeItineraryItem(principal, eventId, itemId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);
  assertCanManage(principal, event);

  const tour = await prisma.tourDetails.findUnique({ where: { eventId }, select: { id: true } });
  if (!tour) throw new NotFoundError('Tour details not found');

  const item = await prisma.tourItineraryItem.findFirst({ where: { id: itemId, tourId: tour.id }, select: { id: true } });
  if (!item) throw new NotFoundError('Itinerary item not found');

  await prisma.$transaction(async (tx) => {
    await tx.tourItineraryItem.delete({ where: { id: itemId } });
    await recordAudit(
      { actorId: principal.userId, action: 'tour.itinerary.remove', targetType: 'event', targetId: eventId, before: { itemId }, ip },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Groups / transport (basic only)
// ---------------------------------------------------------------------------

export async function addGroup(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);
  assertCanManage(principal, event);

  const tour = await prisma.tourDetails.findUnique({ where: { eventId }, select: { id: true } });
  if (!tour) throw new NotFoundError('Create the tour details first');

  return prisma.$transaction(async (tx) => {
    const group = await tx.tourGroup.create({
      data: {
        tourId: tour.id,
        name: input.name,
        capacity: input.capacity ?? null,
        vehicleInfo: input.vehicleInfo ?? null,
      },
      select: { id: true, name: true, capacity: true, vehicleInfo: true },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'tour.group.add', targetType: 'event', targetId: eventId, after: { groupId: group.id }, ip },
      tx,
    );
    return group;
  });
}

export async function removeGroup(principal, eventId, groupId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await assertTourEvent(prisma, eventId);
  assertCanManage(principal, event);

  const tour = await prisma.tourDetails.findUnique({ where: { eventId }, select: { id: true } });
  if (!tour) throw new NotFoundError('Tour details not found');

  const group = await prisma.tourGroup.findFirst({ where: { id: groupId, tourId: tour.id }, select: { id: true } });
  if (!group) throw new NotFoundError('Tour group not found');

  await prisma.$transaction(async (tx) => {
    await tx.tourGroup.delete({ where: { id: groupId } });
    await recordAudit(
      { actorId: principal.userId, action: 'tour.group.remove', targetType: 'event', targetId: eventId, before: { groupId }, ip },
      tx,
    );
  });
}
