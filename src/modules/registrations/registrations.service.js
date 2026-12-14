import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  FeatureUnavailableError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { getOwnedMediaForPurpose } from '../media/media.service.js';
import { issueTicket } from '../attendance/tickets.service.js';
import { resolveUserKind } from '../access-control/access-control.service.js';
import { queueTicketEmailForRegistration } from '../email/email.service.js';
import { notifyRegistrationStatus, notifyEventUpdate } from '../notifications/notifications.service.js';
import {
  canRegistrationTransition,
  initialStatusFor,
  initialPaymentStatusFor,
  isConfirmationSatisfied,
  CAPACITY_HOLDING_STATUSES,
} from './registrations.constants.js';

const SORTABLE = ['registeredAt', 'createdAt', 'status'];

const SELECT = {
  id: true,
  eventId: true,
  userId: true,
  status: true,
  paymentStatus: true,
  registeredAt: true,
  confirmedAt: true,
  cancelledAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, fullName: true, email: true, studentId: true } },
  answers: {
    select: { formFieldId: true, value: true, valueJson: true, formField: { select: { label: true, fieldType: true } } },
  },
  documents: { select: { id: true, mediaId: true, documentType: true } },
};

function assertEventVisible(principal, event) {
  if (principal.isSuperAdmin) return;
  if (event.departmentId && principal.departmentPermissions.has(event.departmentId)) {
    const g = principal.departmentPermissions.get(event.departmentId);
    if (g.has('registration:read_dept') || g.has('registration:approve') || g.has('event:read_dept') || g.has('*')) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const g = principal.eventPermissions.get(event.id);
    if (g.has('registration:read_assigned') || g.has('registration:approve') || g.has('registration:read_participant_data') || g.has('*')) return;
  }
  throw new NotFoundError('Event not found');
}

/** Validate submitted answers against the event's form field definitions. */
function validateAnswers(fields, answers) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const seen = new Set();
  const errors = [];

  for (const answer of answers) {
    if (!byId.has(answer.formFieldId)) {
      errors.push({ field: 'answers', code: 'unknown_field', message: `Unknown form field ${answer.formFieldId}` });
      continue;
    }
    if (seen.has(answer.formFieldId)) {
      errors.push({ field: 'answers', code: 'duplicate_field', message: 'Duplicate answer for the same field' });
    }
    seen.add(answer.formFieldId);
  }

  for (const field of fields) {
    const answer = answers.find((a) => a.formFieldId === field.id);
    const hasValue = answer !== undefined && answer.value !== null && answer.value !== undefined;
    const hasJson = answer !== undefined && answer.valueJson !== null && answer.valueJson !== undefined;
    const provided = hasValue || hasJson;

    if (field.isRequired && !provided) {
      errors.push({ field: field.label, code: 'required', message: `"${field.label}" is required` });
      continue;
    }
    if (!provided) continue;

    const options = Array.isArray(field.options) ? field.options : [];
    switch (field.fieldType) {
      case 'NUMBER':
        if (hasValue && Number.isNaN(Number(answer.value))) {
          errors.push({ field: field.label, code: 'invalid_number', message: `"${field.label}" must be a number` });
        }
        break;
      case 'DATE':
        if (hasValue && Number.isNaN(Date.parse(answer.value))) {
          errors.push({ field: field.label, code: 'invalid_date', message: `"${field.label}" must be a date` });
        }
        break;
      case 'SELECT':
        if (hasValue && options.length && !options.includes(answer.value)) {
          errors.push({ field: field.label, code: 'invalid_option', message: `"${field.label}" has an invalid option` });
        }
        break;
      case 'MULTISELECT': {
        const values = Array.isArray(answer.valueJson) ? answer.valueJson : [];
        if (options.length && values.some((v) => !options.includes(v))) {
          errors.push({ field: field.label, code: 'invalid_option', message: `"${field.label}" has an invalid option` });
        }
        break;
      }
      default:
        break;
    }
  }

  if (errors.length > 0) {
    throw new UnprocessableError('Registration form is invalid', 'invalid_form');
  }
}

async function writeHistory(tx, registrationId, fromStatus, toStatus, actorId, reason = null) {
  await tx.registrationStatusHistory.create({
    data: { registrationId, fromStatus, toStatus, actorId, reason },
  });
}

/**
 * Register the authenticated user for an event.
 *
 * Concurrency: capacity is enforced by a row lock (`SELECT ... FOR UPDATE`) on
 * the event inside the transaction, so concurrent registrations cannot
 * overbook. A partial unique index (see migration SQL) is the second guard
 * against duplicate active registrations.
 */
export async function register(userId, eventId, input) {
  const prisma = getPrisma();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true, status: true, visibility: true, audience: true, departmentId: true,
      requiresApproval: true, allowWaitlist: true, capacity: true, registeredCount: true,
      registrationOpenAt: true, registrationCloseAt: true, startAt: true,
      facultyRegistrationEnabled: true,
    },
  });
  if (!event) throw new NotFoundError('Event not found');

  // Only published events accept registrations.
  if (event.status !== 'PUBLISHED') {
    throw new UnprocessableError('Event is not open for registration', 'registration_closed');
  }

  // Faculty participation is opt-in per event. Students remain eligible.
  const kind = await resolveUserKind(userId);
  if ((kind.isFaculty || kind.isFacultyStaff) && !event.facultyRegistrationEnabled) {
    throw new ForbiddenError(
      'Faculty registration is not enabled for this event',
      'faculty_registration_disabled',
    );
  }

  const now = Date.now();
  if (now < new Date(event.registrationOpenAt).getTime() || now > new Date(event.registrationCloseAt).getTime()) {
    throw new UnprocessableError('Registration window is closed', 'registration_closed');
  }

  // Eligibility: audience rules.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, departmentId: true } });
  if (event.audience === 'DEPARTMENT' && user.departmentId !== event.departmentId) {
    throw new ForbiddenError('This event is restricted to its department');
  }

  const fields = await prisma.registrationFormField.findMany({ where: { eventId } });
  validateAnswers(fields, input.answers ?? []);

  // Every attached document must be a file THIS user uploaded as a registration
  // document. Without this, a caller could attach another user's private media
  // (e.g. a payment proof) by guessing its id.
  const documentMediaIds = input.documentMediaIds ?? [];
  for (const mediaId of documentMediaIds) {
    await getOwnedMediaForPurpose(userId, mediaId, 'REGISTRATION_DOCUMENT');
  }

  const paymentConfig = await prisma.eventPaymentConfig.findUnique({ where: { eventId } });

  const registration = await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction and lock the event row.
    await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;
    const current = await tx.event.findUnique({
      where: { id: eventId },
      select: { registeredCount: true, capacity: true, requiresApproval: true, allowWaitlist: true, status: true },
    });

    if (current.status !== 'PUBLISHED') {
      throw new UnprocessableError('Event is not open for registration', 'registration_closed');
    }

    let status = initialStatusFor(current);
    let holdsCapacity = CAPACITY_HOLDING_STATUSES.includes(status);

    if (holdsCapacity && current.registeredCount >= current.capacity) {
      if (current.allowWaitlist) {
        // D-B resolved: a WAITLISTED entry does NOT consume a capacity slot.
        status = 'WAITLISTED';
        holdsCapacity = false;
      } else {
        throw new ConflictError('Event is at capacity', 'capacity_exceeded');
      }
    }

    let registration;
    try {
      registration = await tx.registration.create({
        data: {
          eventId,
          userId,
          status,
          paymentStatus: initialPaymentStatusFor(event, paymentConfig),
          registeredAt: new Date(),
          answers: {
            create: (input.answers ?? []).map((a) => ({
              formFieldId: a.formFieldId,
              value: a.value ?? null,
              valueJson: a.valueJson ?? null,
            })),
          },
          documents: {
            create: documentMediaIds.map((mediaId) => ({ mediaId, documentType: 'REGISTRATION' })),
          },
        },
        select: SELECT,
      });
    } catch (err) {
      // Partial unique index on active registrations.
      if (err?.code === 'P2002' || /registrations_active_unique/.test(err?.message ?? '')) {
        throw new ConflictError('You are already registered for this event', 'duplicate_registration');
      }
      throw err;
    }

    if (holdsCapacity) {
      await tx.event.update({ where: { id: eventId }, data: { registeredCount: { increment: 1 } } });
    }

    await writeHistory(tx, registration.id, null, status, userId);

    // Confirmation cascade: free event (WAIVED) + auto-approved → CONFIRMED.
    if (isConfirmationSatisfied(registration)) {
      const confirmed = await tx.registration.update({
        where: { id: registration.id },
        data: { status: 'CONFIRMED', confirmedAt: new Date() },
        select: SELECT,
      });
      await writeHistory(tx, registration.id, 'APPROVED', 'CONFIRMED', null);
      await issueTicket(tx, registration.id, { actorId: userId });
      registration = confirmed;
    }

    await recordAudit(
      { actorId: userId, action: 'registration.create', targetType: 'registration', targetId: registration.id, after: { eventId, status: registration.status } },
      tx,
    );

    return registration;
  });

  // Queue the ticket email AFTER commit. Failures are swallowed inside the
  // email module and can never affect the registration.
  if (registration.status === 'CONFIRMED') {
    queueTicketEmailForRegistration(registration.id).catch(() => {});
  }
  return registration;
}

export async function getMyRegistrations(userId, query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = { userId };
  if (query.status) where.status = query.status;

  const [total, rows] = await prisma.$transaction([
    prisma.registration.count({ where }),
    prisma.registration.findMany({
      where,
      orderBy: buildOrderBy(query.sort, SORTABLE, { defaultSort: '-registeredAt' }) ?? [{ registeredAt: 'desc' }],
      skip,
      take,
      select: { ...SELECT, event: { select: { id: true, title: true, startAt: true, venue: true, status: true } } },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function getRegistration(id, principal) {
  const prisma = getPrisma();
  const reg = await prisma.registration.findUnique({
    where: { id },
    select: { ...SELECT, event: { select: { id: true, departmentId: true, title: true } } },
  });
  if (!reg) throw new NotFoundError('Registration not found');

  // Owner may always read their own; staff need event scope.
  if (reg.userId === principal.userId || principal.isSuperAdmin) return reg;
  assertEventVisible(principal, { id: reg.eventId, departmentId: reg.event.departmentId });
  return reg;
}

export async function listEventRegistrations(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertEventVisible(principal, event);

  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId };
  if (query.status) where.status = query.status;
  if (query.paymentStatus) where.paymentStatus = query.paymentStatus;
  if (query.q) {
    where.user = {
      OR: [
        { fullName: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
        { studentId: { contains: query.q, mode: 'insensitive' } },
      ],
    };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.registration.count({ where }),
    prisma.registration.findMany({
      where,
      orderBy: buildOrderBy(query.sort, SORTABLE, { defaultSort: 'registeredAt' }) ?? [{ registeredAt: 'asc' }],
      skip,
      take,
      select: SELECT,
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function getStatusHistory(principal, id, query) {
  await getRegistration(id, principal); // authorization + existence
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = { registrationId: id };
  const [total, rows] = await prisma.$transaction([
    prisma.registrationStatusHistory.count({ where }),
    prisma.registrationStatusHistory.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }],
      skip,
      take,
      select: { id: true, fromStatus: true, toStatus: true, reason: true, createdAt: true, actor: { select: { id: true, fullName: true } } },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

/** Staff review actions: approve / reject. */
export async function reviewRegistration(principal, id, action, { reason = null, ip = null } = {}) {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM events WHERE id = (SELECT event_id FROM registrations WHERE id = ${id}::uuid) FOR UPDATE`;

    const reg = await tx.registration.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        eventId: true,
        status: true,
        paymentStatus: true,
        event: { select: { departmentId: true, title: true } },
      },
    });
    if (!reg) throw new NotFoundError('Registration not found');
    assertEventVisible(principal, { id: reg.eventId, departmentId: reg.event.departmentId });

    if (!canRegistrationTransition(action, reg.status)) {
      throw new ConflictError(`Cannot ${action} a registration in ${reg.status} status`, 'invalid_transition');
    }

    const historyStatus = action === 'approve' ? 'APPROVED' : action === 'reject' ? 'REJECTED' : 'WAITLISTED';
    let status = historyStatus;

    // Capacity accounting: a PENDING/APPROVED/CONFIRMED registration already
    // holds a slot. WAITLISTED does not. Moving into the waitlist releases a
    // slot; approving a waitlisted entry must claim one.
    const heldCapacity = CAPACITY_HOLDING_STATUSES.includes(reg.status);

    if (action === 'approve' && reg.status === 'WAITLISTED') {
      const event = await tx.event.findUnique({ where: { id: reg.eventId }, select: { registeredCount: true, capacity: true } });
      if (event.registeredCount >= event.capacity) {
        throw new ConflictError('Event is at capacity', 'capacity_exceeded');
      }
      await tx.event.update({ where: { id: reg.eventId }, data: { registeredCount: { increment: 1 } } });
    } else if (action !== 'approve' && heldCapacity) {
      await tx.event.updateMany({
        where: { id: reg.eventId, registeredCount: { gt: 0 } },
        data: { registeredCount: { decrement: 1 } },
      });
    }

    // Confirmation cascade on approve.
    if (action === 'approve' && isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: reg.paymentStatus })) {
      status = 'CONFIRMED';
    }

    const updated = await tx.registration.update({
      where: { id },
      data: { status, ...(status === 'CONFIRMED' ? { confirmedAt: new Date() } : {}) },
      select: SELECT,
    });
    await writeHistory(tx, id, reg.status, historyStatus, principal.userId, reason);
    if (status === 'CONFIRMED') {
      await writeHistory(tx, id, 'APPROVED', 'CONFIRMED', principal.userId);
      // Issue the ticket within the same confirmation transaction.
      const existing = await tx.ticket.findFirst({ where: { registrationId: id, status: 'ACTIVE' }, select: { id: true } });
      if (!existing) {
        await issueTicket(tx, id, { actorId: principal.userId, ip });
      }
    }
    await recordAudit(
      { actorId: principal.userId, action: `registration.${action}`, targetType: 'registration', targetId: id, before: { status: reg.status }, after: { status, reason }, ip },
      tx,
    );
    return { updated, notify: { userId: reg.userId, eventTitle: reg.event.title, status, reason } };
  });

  // Notify AFTER commit. Fire-and-forget: never affects the decision above.
  notifyRegistrationStatus(result.notify.userId, {
    registrationId: id,
    eventTitle: result.notify.eventTitle,
    status: result.notify.status,
    reason: result.notify.reason,
  }).catch(() => {});

  if (result.updated.status === 'CONFIRMED') {
    queueTicketEmailForRegistration(result.updated.id).catch(() => {});
  }

  return result.updated;
}

/**
 * Self-cancellation (D-17 default: allowed for PENDING/APPROVED/CONFIRMED before
 * the event starts). Releases capacity atomically.
 */
export async function cancelRegistration(userId, id, { reason = null } = {}) {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    const reg = await tx.registration.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        eventId: true,
        status: true,
        paymentStatus: true,
        event: { select: { startAt: true, title: true } },
      },
    });
    if (!reg || reg.userId !== userId) throw new NotFoundError('Registration not found');

    if (!canRegistrationTransition('cancel', reg.status)) {
      throw new ConflictError(`Cannot cancel a registration in ${reg.status} status`, 'invalid_transition');
    }
    if (Date.now() >= new Date(reg.event.startAt).getTime()) {
      throw new UnprocessableError('Cannot cancel after the event has started', 'cancellation_window_closed');
    }

    const updated = await tx.registration.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
      select: SELECT,
    });
    // Only release a capacity slot if this registration actually held one.
    // (A WAITLISTED registration never incremented the counter; decrementing it
    // would drive registered_count below zero and violate the DB check.)
    if (CAPACITY_HOLDING_STATUSES.includes(reg.status)) {
      await tx.event.updateMany({
        where: { id: reg.eventId, registeredCount: { gt: 0 } },
        data: { registeredCount: { decrement: 1 } },
      });
    }
    // Revoke any active ticket for this registration.
    await tx.ticket.updateMany({
      where: { registrationId: id, status: { in: ['ACTIVE', 'USED'] } },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    await writeHistory(tx, id, reg.status, 'CANCELLED', userId, reason);

    // A cancelled registration that already has money attributed to it needs a
    // human decision (refund policy is D-10, unresolved). Surface it to the
    // assigned verifiers rather than auto-refunding.
    const needsRefundAttention =
      reg.paymentStatus === 'VERIFIED' || reg.paymentStatus === 'SUBMITTED' || reg.paymentStatus === 'UNDER_REVIEW';

    let verifierIds = [];
    if (needsRefundAttention) {
      const assignments = await tx.eventAssignment.findMany({
        where: { eventId: reg.eventId, assignmentType: 'PAYMENT_VERIFIER' },
        select: { userId: true },
      });
      verifierIds = assignments.map((a) => a.userId);
      await recordAudit(
        {
          actorId: userId,
          action: 'registration.cancel.payment_followup',
          targetType: 'registration',
          targetId: id,
          before: { paymentStatus: reg.paymentStatus },
          after: { requiresRefundReview: true },
        },
        tx,
      );
    }

    await recordAudit(
      { actorId: userId, action: 'registration.cancel', targetType: 'registration', targetId: id, before: { status: reg.status }, reason },
      tx,
    );

    return { updated, verifierIds, eventTitle: reg.event.title, needsRefundAttention };
  });

  if (result.needsRefundAttention && result.verifierIds.length > 0) {
    notifyEventUpdate(result.verifierIds, {
      eventId: result.updated.eventId,
      eventTitle: result.eventTitle,
      message: 'a participant with a recorded payment cancelled; a refund decision is required',
    }).catch(() => {});
  }

  return result.updated;
}

export function waitlistNotApproved() {
  throw new FeatureUnavailableError('Waiting list is not enabled (decision D-B pending)');
}

/** Move a PENDING registration to the waitlist (D-B resolved). */
export async function waitlistRegistration(principal, id, { reason = null, ip = null } = {}) {
  return reviewRegistration(principal, id, 'waitlist', { reason, ip });
}

// ---------------------------------------------------------------------------
// Form fields
// ---------------------------------------------------------------------------

export async function listFormFields(eventId) {
  const prisma = getPrisma();
  return prisma.registrationFormField.findMany({
    where: { eventId },
    orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, label: true, fieldType: true, isRequired: true, options: true, orderIndex: true },
  });
}

export async function createFormField(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true, status: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertEventVisible(principal, event);
  if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(event.status)) {
    throw new ConflictError('Cannot add form fields to a closed event', 'invalid_transition');
  }

  return prisma.$transaction(async (tx) => {
    const field = await tx.registrationFormField.create({
      data: { eventId, label: input.label, fieldType: input.fieldType, isRequired: input.isRequired, options: input.options ?? null, orderIndex: input.orderIndex },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'registration.form_field.create', targetType: 'event', targetId: eventId, after: { label: field.label }, ip },
      tx,
    );
    return field;
  });
}

export async function updateFormField(principal, eventId, fieldId, input, { ip } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertEventVisible(principal, event);

  const field = await prisma.registrationFormField.findFirst({ where: { id: fieldId, eventId } });
  if (!field) throw new NotFoundError('Form field not found');

  return prisma.$transaction(async (tx) => {
    const updated = await tx.registrationFormField.update({ where: { id: fieldId }, data: input });
    await recordAudit(
      { actorId: principal.userId, action: 'registration.form_field.update', targetType: 'event', targetId: eventId, before: { label: field.label }, after: { label: updated.label }, ip },
      tx,
    );
    return updated;
  });
}

export async function deleteFormField(principal, eventId, fieldId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertEventVisible(principal, event);

  const field = await prisma.registrationFormField.findFirst({ where: { id: fieldId, eventId } });
  if (!field) throw new NotFoundError('Form field not found');

  const answerCount = await prisma.registrationAnswer.count({ where: { formFieldId: fieldId } });
  if (answerCount > 0) {
    throw new ConflictError('Cannot delete a form field that already has answers', 'field_has_answers');
  }

  await prisma.registrationFormField.delete({ where: { id: fieldId } });
}
