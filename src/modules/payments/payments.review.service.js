import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { canPaymentTransition, DECISION_ACTION } from './payments.review.constants.js';
import { isConfirmationSatisfied } from '../registrations/registrations.constants.js';
import { issueTicket } from '../attendance/tickets.service.js';
import { notifyPaymentStatus } from '../notifications/notifications.service.js';

/**
 * Re-evaluate registration confirmation after a payment decision.
 *
 * This is the single place the confirmation predicate is applied on the payment
 * side. A registration becomes CONFIRMED only when it is APPROVED (or already
 * CONFIRMED) AND payment is VERIFIED/WAIVED. If the registration is still
 * PENDING, payment may be VERIFIED while the registration stays PENDING — the
 * cascade happens later at registration approval.
 *
 * Must be called inside a transaction with `tx`.
 */
async function recalcConfirmation(tx, registrationId) {
  const reg = await tx.registration.findUnique({
    where: { id: registrationId },
    select: { id: true, status: true, paymentStatus: true, confirmedAt: true },
  });
  if (!reg) return null;

  const satisfied = isConfirmationSatisfied({ status: reg.status, paymentStatus: reg.paymentStatus });

  // Never un-confirm here; that is a separate, explicit decision.
  if (satisfied && reg.status !== 'CONFIRMED') {
    const updated = await tx.registration.update({
      where: { id: registrationId },
      data: { status: 'CONFIRMED', confirmedAt: new Date() },
      select: { id: true, status: true, paymentStatus: true, confirmedAt: true },
    });
    await tx.registrationStatusHistory.create({
      data: { registrationId, fromStatus: 'APPROVED', toStatus: 'CONFIRMED', actorId: null, reason: 'payment_verified' },
    });
    // Issue the ticket as part of the same confirmation transaction.
    const existingActive = await tx.ticket.findFirst({
      where: { registrationId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!existingActive) {
      await issueTicket(tx, registrationId, { actorId: null });
    }
    return updated;
  }
  return reg;
}

/** Load a submission with the event context needed for authorization. */
async function loadSubmission(prisma, submissionId) {
  const sub = await prisma.paymentSubmission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      registrationId: true,
      method: true,
      amount: true,
      status: true,
      referenceNormalized: true,
      registration: {
        select: {
          id: true,
          userId: true,
          status: true,
          paymentStatus: true,
          eventId: true,
          event: { select: { id: true, departmentId: true, title: true } },
        },
      },
    },
  });
  if (!sub) throw new NotFoundError('Payment submission not found');
  return sub;
}

/**
 * Verify the caller is an assigned verifier for this event.
 *
 * AUTHORIZATION SOURCE: `event_assignments` with assignment type
 * PAYMENT_VERIFIER (or an explicit `payment:verify` permission override).
 * This is independent of the middleware pre-check and is the authoritative gate
 * (defense in depth against a mis-wired route).
 */
async function assertAssignedVerifier(prisma, principal, eventId) {
  if (principal.isSuperAdmin) return;

  const assignment = await prisma.eventAssignment.findFirst({
    where: { eventId, userId: principal.userId, assignmentType: 'PAYMENT_VERIFIER' },
    select: { id: true, permissionsOverride: true },
  });
  if (assignment) return;

  // An explicit per-assignment permission override also grants verification.
  if (principal.eventPermissions.has(eventId)) {
    const granted = principal.eventPermissions.get(eventId);
    if (granted.has('payment:verify') || granted.has('*')) {
      const anyAssignment = await prisma.eventAssignment.findFirst({
        where: { eventId, userId: principal.userId },
        select: { id: true },
      });
      if (anyAssignment) return;
    }
  }

  // Deny: not an assigned verifier for this event.
  throw new ForbiddenError('You are not an assigned payment verifier for this event');
}

function serializeReview(review, reviewer) {
  return {
    id: review.id,
    decision: review.decision,
    reason: review.reason,
    note: review.note,
    createdAt: review.createdAt,
    reviewer: reviewer ? { id: reviewer.id, fullName: reviewer.fullName } : null,
  };
}

async function applyDecision(principal, submissionId, decision, { reason = null, note = null, ip = null } = {}) {
  const prisma = getPrisma();
  const action = DECISION_ACTION[decision];

  const result = await prisma.$transaction(async (tx) => {
    const sub = await loadSubmission(tx, submissionId);
    await assertAssignedVerifier(tx, principal, sub.registration.eventId);

    // Free events bypass verification entirely.
    const config = await tx.eventPaymentConfig.findUnique({ where: { eventId: sub.registration.eventId } });
    if (config && !config.isPaid) {
      throw new UnprocessableError('This event is free; payment verification does not apply', 'free_event');
    }

    // Enforce state transition on the registration-level payment status.
    if (!canPaymentTransition(action, sub.registration.paymentStatus)) {
      throw new ConflictError(
        `Cannot ${decision} payment while status is ${sub.registration.paymentStatus}`,
        'invalid_transition',
      );
    }

    const toStatus =
      decision === 'VERIFY' ? 'VERIFIED' : decision === 'REJECT' ? 'REJECTED' : 'RESUBMISSION_REQUIRED';

    const review = await tx.paymentReview.create({
      data: {
        submissionId,
        reviewerId: principal.userId,
        decision,
        reason,
        note,
      },
    });

    // Submission row keeps its own status; it is never mutated in a way that
    // erases evidence. We update the status field and reviewedAt only.
    await tx.paymentSubmission.update({
      where: { id: submissionId },
      data: { status: toStatus, reviewedAt: new Date() },
    });

    await tx.registration.update({
      where: { id: sub.registrationId },
      data: { paymentStatus: toStatus },
    });

    // Recalculate confirmation. Only VERIFIED can confirm.
    let registration = null;
    if (decision === 'VERIFY') {
      registration = await recalcConfirmation(tx, sub.registrationId);
    } else {
      registration = await tx.registration.findUnique({
        where: { id: sub.registrationId },
        select: { id: true, status: true, paymentStatus: true, confirmedAt: true },
      });
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: `payment.review.${decision.toLowerCase()}`,
        targetType: 'registration',
        targetId: sub.registrationId,
        before: { paymentStatus: sub.registration.paymentStatus },
        after: { paymentStatus: toStatus, decision, submissionId, reason },
        ip,
      },
      tx,
    );

    return {
      submission: {
        id: submissionId,
        method: sub.method,
        amount: sub.amount.toString(),
        status: toStatus,
        reviewedAt: review.createdAt,
      },
      review: serializeReview(review, { id: principal.userId, fullName: null }),
      registration,
      notify: {
        userId: sub.registration.userId,
        eventTitle: sub.registration.event?.title ?? 'the event',
        status: toStatus,
        reason,
      },
    };
  });

  // Notify AFTER commit. Fire-and-forget: never affects the decision.
  notifyPaymentStatus(result.notify.userId, {
    registrationId: submissionId,
    eventTitle: result.notify.eventTitle,
    status: result.notify.status,
    reason: result.notify.reason,
  }).catch(() => {});

  return {
    submission: result.submission,
    review: result.review,
    registration: result.registration,
  };
}

export async function verifyPayment(principal, submissionId, { note = null, ip = null } = {}) {
  return applyDecision(principal, submissionId, 'VERIFY', { note, ip });
}

export async function rejectPayment(principal, submissionId, { reason, ip = null }) {
  return applyDecision(principal, submissionId, 'REJECT', { reason, ip });
}

export async function requestResubmission(principal, submissionId, { reason, ip = null }) {
  return applyDecision(principal, submissionId, 'REQUEST_RESUBMISSION', { reason, ip });
}

/**
 * Add an internal review note without changing the payment decision.
 *
 * A note is not a decision, so it must not create a PaymentReview row (that
 * would imply a verify/reject/resubmission). Notes are recorded append-only on
 * the audit log, which preserves who said what and when.
 */
export async function addReviewNote(principal, submissionId, { note, ip = null }) {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const sub = await loadSubmission(tx, submissionId);
    await assertAssignedVerifier(tx, principal, sub.registration.eventId);

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'payment.review.note',
        targetType: 'registration',
        targetId: sub.registrationId,
        after: { submissionId, note },
        ip,
      },
      tx,
    );

    return { submissionId, note, addedAt: new Date() };
  });
}

/**
 * Move a submitted payment into UNDER_REVIEW. Idempotent and optional; most
 * verifiers verify/reject directly from SUBMITTED.
 */
export async function openReview(principal, submissionId, { ip = null } = {}) {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const sub = await loadSubmission(tx, submissionId);
    await assertAssignedVerifier(tx, principal, sub.registration.eventId);

    if (sub.registration.paymentStatus === 'UNDER_REVIEW') {
      return { submissionId, status: 'UNDER_REVIEW', changed: false };
    }
    if (!canPaymentTransition('openReview', sub.registration.paymentStatus)) {
      throw new ConflictError(`Cannot open review while status is ${sub.registration.paymentStatus}`, 'invalid_transition');
    }
    await tx.registration.update({ where: { id: sub.registrationId }, data: { paymentStatus: 'UNDER_REVIEW' } });
    await tx.paymentSubmission.update({ where: { id: submissionId }, data: { status: 'UNDER_REVIEW' } });
    await recordAudit(
      { actorId: principal.userId, action: 'payment.review.open', targetType: 'registration', targetId: sub.registrationId, after: { submissionId }, ip },
      tx,
    );
    return { submissionId, status: 'UNDER_REVIEW', changed: true };
  });
}

/**
 * Record a refund. Record only — the platform never moves money. The refund
 * does not alter attendance or tickets.
 */
export async function recordRefund(principal, registrationId, input, { ip = null } = {}) {
  const prisma = getPrisma();

  return prisma.$transaction(async (tx) => {
    const reg = await tx.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true,
        paymentStatus: true,
        eventId: true,
        payments: { where: { status: 'VERIFIED' }, select: { id: true, amount: true }, orderBy: { submittedAt: 'desc' }, take: 1 },
      },
    });
    if (!reg) throw new NotFoundError('Registration not found');

    // Only a verified payment can be refunded.
    if (reg.paymentStatus !== 'VERIFIED' && reg.paymentStatus !== 'REFUNDED') {
      throw new ConflictError('Only a verified payment can be refunded', 'invalid_transition');
    }

    const verifiedSubmission = reg.payments[0] ?? null;

    const refund = await tx.refund.create({
      data: {
        registrationId,
        submissionId: verifiedSubmission?.id ?? null,
        amount: input.amount,
        reason: input.reason,
        status: input.status,
        recordedById: principal.userId,
      },
    });

    await tx.registration.update({ where: { id: registrationId }, data: { paymentStatus: 'REFUNDED' } });

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'payment.refund.record',
        targetType: 'registration',
        targetId: registrationId,
        before: { paymentStatus: reg.paymentStatus },
        after: { refundId: refund.id, amount: refund.amount.toString(), status: refund.status, reason: refund.reason },
        ip,
      },
      tx,
    );

    return {
      id: refund.id,
      registrationId,
      submissionId: refund.submissionId,
      amount: refund.amount.toString(),
      reason: refund.reason,
      status: refund.status,
      recordedById: refund.recordedById,
      createdAt: refund.createdAt,
      // Explicit: money is moved outside the platform.
      moneyMoved: false,
    };
  });
}

export async function listRefunds(principal, registrationId) {
  const prisma = getPrisma();
  const reg = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: { id: true, userId: true, eventId: true, event: { select: { departmentId: true } } },
  });
  if (!reg) throw new NotFoundError('Registration not found');

  const isOwner = reg.userId === principal.userId;
  if (!isOwner && !principal.isSuperAdmin) {
    const deptGranted = principal.departmentPermissions.get(reg.event.departmentId);
    const eventGranted = principal.eventPermissions.get(reg.eventId);
    const ok =
      (deptGranted && (deptGranted.has('payment:read_assigned') || deptGranted.has('*'))) ||
      (eventGranted && (eventGranted.has('payment:read_assigned') || eventGranted.has('*')));
    if (!ok) throw new NotFoundError('Registration not found');
  }

  return prisma.refund.findMany({
    where: { registrationId },
    orderBy: [{ createdAt: 'desc' }],
    select: { id: true, amount: true, reason: true, status: true, createdAt: true, submissionId: true },
  });
}

export async function listReviews(principal, submissionId) {
  const prisma = getPrisma();
  const sub = await loadSubmission(prisma, submissionId);
  if (sub.registration.userId !== principal.userId) {
    await assertAssignedVerifier(prisma, principal, sub.registration.eventId);
  }
  return prisma.paymentReview.findMany({
    where: { submissionId },
    orderBy: [{ createdAt: 'asc' }],
    select: {
      id: true, decision: true, reason: true, note: true, createdAt: true,
      reviewer: { select: { id: true, fullName: true } },
    },
  });
}
