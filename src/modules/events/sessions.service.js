import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { EDITABLE_STATUSES } from './events.constants.js';

/**
 * Event sessions and speakers (PROJECT_CONTEXT §5.10, §5.11).
 *
 * These are sub-resources of an event. Speakers are created per event and may
 * be attached to a session; the same person can speak at multiple events.
 *
 * Authorization mirrors the events module: managing requires `event:update`
 * within department scope or an ORGANIZER assignment on the event. Reading uses
 * the same visibility rules as the event itself.
 */

async function loadEventForManage(prisma, eventId) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, departmentId: true, status: true, visibility: true, audience: true },
  });
  if (!event) throw new NotFoundError('Event not found');
  return event;
}

function assertCanManage(principal, event) {
  if (!principal.isSuperAdmin) {
    const hasPermission =
      principal.globalPermissions.has('event:update') ||
      principal.globalPermissions.has('*') ||
      (principal.eventPermissions.has(event.id) &&
        (principal.eventPermissions.get(event.id).has('event:update') ||
          principal.eventPermissions.get(event.id).has('*'))) ||
      (principal.departmentPermissions.has(event.departmentId) &&
        (principal.departmentPermissions.get(event.departmentId).has('event:update') ||
          principal.departmentPermissions.get(event.departmentId).has('*')));
    if (!hasPermission) {
      throw new ForbiddenError('You cannot manage sessions or speakers for this event');
    }
  }
  if (!EDITABLE_STATUSES.includes(event.status)) {
    throw new ConflictError(
      `Cannot manage sessions or speakers for an event in ${event.status} status`,
      'invalid_transition',
    );
  }
}

async function assertCanRead(principal, event) {
  if (principal.isSuperAdmin) return;
  const ev = principal.eventPermissions.get(event.id);
  if (ev && (ev.has('event:read_assigned') || ev.has('*'))) return;
  const dept = principal.departmentPermissions.get(event.departmentId);
  if (dept && (dept.has('event:read_dept') || dept.has('*'))) return;
  if (principal.globalPermissions.has('event:read_any') || principal.globalPermissions.has('*')) return;
  // Published public event content follows the same visibility rules as the
  // event itself, so participants can browse the schedule before registering.
  if (event.status === 'PUBLISHED' && event.visibility === 'PUBLIC') {
    const audienceAllows =
      event.audience !== 'DEPARTMENT' ||
      Boolean(principal.departmentId && principal.departmentId === event.departmentId);
    if (audienceAllows) return;
  }
  // Registered participants can view the schedule and speakers for their event.
  const registration = await getPrisma().registration.findFirst({
    where: { eventId: event.id, userId: principal.userId },
    select: { id: true },
  });
  if (registration) return;
  throw new NotFoundError('Event not found');
}

const SESSION_SELECT = {
  id: true,
  eventId: true,
  title: true,
  description: true,
  startAt: true,
  endAt: true,
  venue: true,
  orderIndex: true,
  createdAt: true,
  eventSpeakers: {
    select: { speaker: { select: { id: true, name: true, designation: true, organization: true } } },
  },
};

const SPEAKER_LINK_SELECT = {
  id: true,
  name: true,
  designation: true,
  organization: true,
  bio: true,
  photoMediaId: true,
  createdAt: true,
  eventSpeakers: { select: { eventId: true, sessionId: true } },
};

function serializeSession(session) {
  return {
    id: session.id,
    eventId: session.eventId,
    title: session.title,
    description: session.description,
    startAt: session.startAt,
    endAt: session.endAt,
    venue: session.venue,
    orderIndex: session.orderIndex,
    createdAt: session.createdAt,
    speakers: (session.eventSpeakers ?? []).map((es) => es.speaker),
  };
}

function serializeSpeaker(link, speaker) {
  return {
    id: speaker.id,
    eventId: link.eventId,
    sessionId: link.sessionId,
    name: speaker.name,
    designation: speaker.designation,
    organization: speaker.organization,
    bio: speaker.bio,
    photoMediaId: speaker.photoMediaId,
    createdAt: speaker.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export async function listSessions(principal, eventId) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  await assertCanRead(principal, event);

  const sessions = await prisma.eventSession.findMany({
    where: { eventId },
    orderBy: [{ orderIndex: 'asc' }, { startAt: 'asc' }],
    select: SESSION_SELECT,
  });
  return sessions.map(serializeSession);
}

export async function createSession(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  // A session must sit inside its event's window.
  const parent = await prisma.event.findUnique({
    where: { id: eventId },
    select: { startAt: true, endAt: true },
  });
  if (input.startAt < parent.startAt || input.endAt > parent.endAt) {
    throw new UnprocessableError('Session must fall within the event start and end times', 'session_outside_event');
  }

  return prisma.$transaction(async (tx) => {
    let orderIndex = input.orderIndex;
    if (orderIndex === undefined) {
      const last = await tx.eventSession.findFirst({
        where: { eventId },
        orderBy: { orderIndex: 'desc' },
        select: { orderIndex: true },
      });
      orderIndex = (last?.orderIndex ?? -1) + 1;
    }

    const session = await tx.eventSession.create({
      data: {
        eventId,
        title: input.title,
        description: input.description ?? null,
        startAt: input.startAt,
        endAt: input.endAt,
        venue: input.venue ?? null,
        orderIndex,
      },
      select: SESSION_SELECT,
    });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.session.create',
        targetType: 'event',
        targetId: eventId,
        after: { sessionId: session.id, title: session.title },
        ip,
      },
      tx,
    );
    return serializeSession(session);
  });
}

export async function updateSession(principal, eventId, sessionId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  const existing = await prisma.eventSession.findFirst({
    where: { id: sessionId, eventId },
    select: { id: true, startAt: true, endAt: true, title: true },
  });
  if (!existing) throw new NotFoundError('Session not found');

  const startAt = input.startAt ?? existing.startAt;
  const endAt = input.endAt ?? existing.endAt;
  if (endAt.getTime() <= startAt.getTime()) {
    throw new UnprocessableError('endAt must be after startAt', 'invalid_time_range');
  }

  const parent = await prisma.event.findUnique({
    where: { id: eventId },
    select: { startAt: true, endAt: true },
  });
  if (startAt < parent.startAt || endAt > parent.endAt) {
    throw new UnprocessableError('Session must fall within the event start and end times', 'session_outside_event');
  }

  return prisma.$transaction(async (tx) => {
    const session = await tx.eventSession.update({
      where: { id: sessionId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
        ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
        ...(input.venue !== undefined ? { venue: input.venue } : {}),
        ...(input.orderIndex !== undefined ? { orderIndex: input.orderIndex } : {}),
      },
      select: SESSION_SELECT,
    });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.session.update',
        targetType: 'event',
        targetId: eventId,
        before: { sessionId, title: existing.title },
        after: { sessionId, title: session.title },
        ip,
      },
      tx,
    );
    return serializeSession(session);
  });
}

export async function deleteSession(principal, eventId, sessionId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  const existing = await prisma.eventSession.findFirst({
    where: { id: sessionId, eventId },
    select: { id: true, title: true },
  });
  if (!existing) throw new NotFoundError('Session not found');

  await prisma.$transaction(async (tx) => {
    // Speaker links pointing at this session are set to null by the FK rule.
    await tx.eventSession.delete({ where: { id: sessionId } });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.session.delete',
        targetType: 'event',
        targetId: eventId,
        before: { sessionId, title: existing.title },
        ip,
      },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Speakers
// ---------------------------------------------------------------------------

export async function listSpeakers(principal, eventId) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  await assertCanRead(principal, event);

  const links = await prisma.eventSpeaker.findMany({
    where: { eventId },
    select: { eventId: true, sessionId: true, speaker: { select: SPEAKER_LINK_SELECT } },
  });
  return links.map((l) => serializeSpeaker(l, l.speaker));
}

export async function addSpeaker(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  if (input.sessionId) {
    const session = await prisma.eventSession.findFirst({
      where: { id: input.sessionId, eventId },
      select: { id: true },
    });
    if (!session) throw new UnprocessableError('Session does not belong to this event', 'invalid_session');
  }

  return prisma.$transaction(async (tx) => {
    const speaker = await tx.speaker.create({
      data: {
        name: input.name,
        designation: input.designation ?? null,
        organization: input.organization ?? null,
        bio: input.bio ?? null,
        photoMediaId: input.photoMediaId ?? null,
      },
    });

    const link = await tx.eventSpeaker.create({
      data: { eventId, speakerId: speaker.id, sessionId: input.sessionId ?? null },
    });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.speaker.add',
        targetType: 'event',
        targetId: eventId,
        after: { speakerId: speaker.id, name: speaker.name },
        ip,
      },
      tx,
    );
    return serializeSpeaker(link, speaker);
  });
}

export async function updateSpeaker(principal, eventId, speakerId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  const link = await prisma.eventSpeaker.findFirst({
    where: { eventId, speakerId },
    select: { id: true, sessionId: true, speaker: { select: SPEAKER_LINK_SELECT } },
  });
  if (!link) throw new NotFoundError('Speaker not found for this event');

  if (input.sessionId) {
    const session = await prisma.eventSession.findFirst({
      where: { id: input.sessionId, eventId },
      select: { id: true },
    });
    if (!session) throw new UnprocessableError('Session does not belong to this event', 'invalid_session');
  }

  return prisma.$transaction(async (tx) => {
    const speaker = await tx.speaker.update({
      where: { id: speakerId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.designation !== undefined ? { designation: input.designation } : {}),
        ...(input.organization !== undefined ? { organization: input.organization } : {}),
        ...(input.bio !== undefined ? { bio: input.bio } : {}),
        ...(input.photoMediaId !== undefined ? { photoMediaId: input.photoMediaId } : {}),
      },
    });

    const updatedLink =
      input.sessionId !== undefined
        ? await tx.eventSpeaker.update({ where: { id: link.id }, data: { sessionId: input.sessionId } })
        : link;

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.speaker.update',
        targetType: 'event',
        targetId: eventId,
        before: { speakerId, name: link.speaker.name },
        after: { speakerId, name: speaker.name },
        ip,
      },
      tx,
    );
    return serializeSpeaker(updatedLink, speaker);
  });
}

export async function removeSpeaker(principal, eventId, speakerId, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await loadEventForManage(prisma, eventId);
  assertCanManage(principal, event);

  const link = await prisma.eventSpeaker.findFirst({
    where: { eventId, speakerId },
    select: { id: true, speaker: { select: { name: true } } },
  });
  if (!link) throw new NotFoundError('Speaker not found for this event');

  await prisma.$transaction(async (tx) => {
    await tx.eventSpeaker.delete({ where: { id: link.id } });
    // Remove the person record too: speakers are created per event in this
    // module, so an unlinked speaker would otherwise be orphaned.
    await tx.speaker.delete({ where: { id: speakerId } });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'event.speaker.remove',
        targetType: 'event',
        targetId: eventId,
        before: { speakerId, name: link.speaker.name },
        ip,
      },
      tx,
    );
  });
}
