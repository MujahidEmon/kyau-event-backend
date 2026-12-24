import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { canPaymentTransition, DECISION_ACTION } from './payments.review.constants.js';
import { isConfirmationSatisfied } from '../registrations/registrations.constants.js';
import { issueTicket } from '../attendance/tickets.service.js';
import { notifyPaymentStatus } from '../notifications/notifications.service.js';
import { queueTicketEmailForRegistration, processOutbox } from '../email/email.service.js';

const BULK_CONCURRENCY = 8;
const BULK_ALL_PENDING_LIMIT = 500;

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

async function applyDecision(
  principal,
  submissionId,
  decision,
  { reason = null, note = null, ip = null, approvePending = false, options = {} } = {},
) {
  const prisma = getPrisma();
  const action = DECISION_ACTION[decision];

  const result = await prisma.$transaction(async (tx) => {
    // Serialize concurrent decisions on the same submission/registration.
    await tx.$queryRaw`SELECT id FROM payment_submissions WHERE id = ${submissionId}::uuid FOR UPDATE`;
    const sub = await loadSubmission(tx, submissionId);
    await tx.$queryRaw`SELECT id FROM registrations WHERE id = ${sub.registrationId}::uuid FOR UPDATE`;
    if (options.expectedEventId && sub.registration.eventId !== options.expectedEventId) {
      throw new NotFoundError('Payment submission not found');
    }
    if (!options.skipVerifierCheck) {
      await assertAssignedVerifier(tx, principal, sub.registration.eventId);
    }

    // Nobody decides on their own money, whatever role they hold.
    if (sub.registration.userId === principal.userId) {
      throw new ForbiddenError('You cannot review your own payment', 'self_review_forbidden');
    }

    if (!['PENDING', 'APPROVED', 'CONFIRMED'].includes(sub.registration.status)) {
      throw new ConflictError(
        `Cannot review payment for a registration in ${sub.registration.status} status`,
        'invalid_transition',
      );
    }

    // Free events bypass verification entirely.
    const config = options.paymentConfigLoaded
      ? options.paymentConfig
      : await tx.eventPaymentConfig.findUnique({ where: { eventId: sub.registration.eventId } });
    if (config && !config.isPaid) {
      throw new UnprocessableError('This event is free; payment verification does not apply', 'free_event');
    }

    // Enforce the transition on BOTH the submission row and the registration's
    // aggregate payment status. A stale submission (e.g. one already rejected
    // before a resubmission) must never be reviewed against the newer status.
    if (!canPaymentTransition(action, sub.status)) {
      throw new ConflictError(
        `Cannot ${decision} a submission in ${sub.status} status`,
        'invalid_transition',
      );
    }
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

    // Explicit verifier action: approve a still-pending registration so the
    // verification can cascade to CONFIRMED (and issue the ticket). Without
    // this flag, a PENDING registration stays PENDING — the two-stage rule.
    let approvedPending = false;
    if (decision === 'VERIFY' && approvePending && sub.registration.status === 'PENDING') {
      await tx.registration.update({
        where: { id: sub.registrationId },
        data: { status: 'APPROVED' },
      });
      await tx.registrationStatusHistory.create({
        data: {
          registrationId: sub.registrationId,
          fromStatus: 'PENDING',
          toStatus: 'APPROVED',
          actorId: principal.userId,
          reason: 'payment_verified',
        },
      });
      approvedPending = true;
    }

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
        after: { paymentStatus: toStatus, decision, submissionId, reason, approvedPending },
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
      approvedPending,
      registrationId: sub.registrationId,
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
    registrationId: result.registrationId,
    eventTitle: result.notify.eventTitle,
    status: result.notify.status,
    reason: result.notify.reason,
  }).catch(() => {});

  if (result.registration?.id && result.registration.status === 'CONFIRMED') {
    // Bulk verification defers delivery to one outbox pass so 200+ tickets do
    // not spawn 200 concurrent processing loops.
    queueTicketEmailForRegistration(result.registration.id, {
      immediate: options.immediateEmail !== false,
    }).catch(() => {});
  }

  return {
    submission: result.submission,
    review: result.review,
    registration: result.registration,
    approvedPending: result.approvedPending,
  };
}

export async function verifyPayment(
  principal,
  submissionId,
  { note = null, ip = null, approvePending = false } = {},
) {
  return applyDecision(principal, submissionId, 'VERIFY', { note, ip, approvePending });
}

export async function bulkVerifyPayments(
  principal,
  eventId,
  { submissionIds, allPending = false, note = null, approvePending = false, ip = null } = {},
) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, departmentId: true },
  });
  if (!event) throw new NotFoundError('Event not found');
  await assertAssignedVerifier(prisma, principal, eventId);

  const resultsById = new Map();
  let orderedIds = [];

  if (allPending) {
    const rows = await prisma.paymentSubmission.findMany({
      where: {
        status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
        registration: { eventId, status: { in: ['PENDING', 'APPROVED', 'CONFIRMED'] } },
      },
      orderBy: [{ submittedAt: 'asc' }],
      take: BULK_ALL_PENDING_LIMIT,
      select: { id: true },
    });
    orderedIds = rows.map((row) => row.id);
  } else {
    const uniqueIds = [...new Set(submissionIds ?? [])];
    const found = await prisma.paymentSubmission.findMany({
      where: { id: { in: uniqueIds }, registration: { eventId } },
      select: { id: true },
    });
    const foundIds = new Set(found.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        resultsById.set(id, {
          id,
          ok: false,
          code: 'not_found',
          message: 'Payment submission not found',
        });
      }
    }
    orderedIds = uniqueIds;
  }

  const paymentConfig = await prisma.eventPaymentConfig.findUnique({ where: { eventId } });
  const options = {
    skipVerifierCheck: true,
    expectedEventId: eventId,
    paymentConfigLoaded: true,
    paymentConfig,
    immediateEmail: false,
  };
  const toProcess = orderedIds.filter((id) => !resultsById.has(id));

  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(BULK_CONCURRENCY, toProcess.length) },
    async () => {
      while (cursor < toProcess.length) {
        const id = toProcess[cursor];
        cursor += 1;
        try {
          const outcome = await applyDecision(principal, id, 'VERIFY', {
            note,
            ip,
            approvePending,
            options,
          });
          resultsById.set(id, {
            id,
            ok: true,
            submissionId: outcome.submission.id,
            status: outcome.submission.status,
            registrationId: outcome.registration?.id ?? null,
            registrationStatus: outcome.registration?.status ?? null,
            confirmed: outcome.registration?.status === 'CONFIRMED',
            approvedPending: Boolean(outcome.approvedPending),
          });
        } catch (err) {
          resultsById.set(id, {
            id,
            ok: false,
            code: err?.code ?? 'verification_failed',
            message: err?.message ?? 'Could not verify payment',
          });
        }
      }
    },
  );
  await Promise.all(workers);

  const results = orderedIds.map((id) => resultsById.get(id));
  const verified = results.filter((entry) => entry?.ok).length;
  const confirmed = results.filter((entry) => entry?.ok && entry.confirmed).length;

  if (confirmed > 0) {
    // Kick a single delivery pass; the durable outbox worker handles the rest.
    processOutbox({ limit: Math.max(50, Math.min(confirmed, 200)) }).catch(() => {});
  }

  return {
    total: results.length,
    verified,
    failed: results.length - verified,
    confirmed,
    results,
  };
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

    if (
      sub.registration.paymentStatus === 'UNDER_REVIEW' &&
      sub.status === 'UNDER_REVIEW'
    ) {
      return { submissionId, status: 'UNDER_REVIEW', changed: false };
    }
    if (!canPaymentTransition('openReview', sub.status)) {
      throw new ConflictError(`Cannot open review for a submission in ${sub.status} status`, 'invalid_transition');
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
