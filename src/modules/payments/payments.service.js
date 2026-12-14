import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { getOwnedMedia } from '../media/media.service.js';
import { normalizeReference, isValidReference, PAYMENT_METHODS } from './payments.reference.js';

const SORTABLE = ['submittedAt', 'amount', 'status'];

// Payment statuses that allow a new submission.
const SUBMITTABLE_FROM = ['UNPAID', 'REJECTED', 'RESUBMISSION_REQUIRED'];

// A payment may only be submitted against a live registration. REJECTED,
// CANCELLED and WITHDRAWN registrations are terminal for payment.
const PAYMENT_ELIGIBLE_REGISTRATION_STATUSES = ['PENDING', 'APPROVED', 'CONFIRMED'];

function assertCanManage(principal, event) {
  if (principal.isSuperAdmin) return;
  if (event.departmentId && principal.departmentPermissions.has(event.departmentId)) {
    const g = principal.departmentPermissions.get(event.departmentId);
    if (g.has('payment:configure') || g.has('event:update') || g.has('*')) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const g = principal.eventPermissions.get(event.id);
    if (g.has('payment:configure') || g.has('*')) return;
  }
  throw new NotFoundError('Event not found');
}

/**
 * Read access to payment CONFIGURATION (fee, methods, receiver accounts).
 *
 * This is NOT participant payment data. Anyone who may configure the event's
 * payments — or verify them — may read the configuration. Kept separate from
 * `assertCanRead` so the SEC-1 tightening below does not lock a Dept Admin out
 * of the settings it is allowed to edit.
 */
function assertCanReadConfig(principal, event) {
  if (principal.isSuperAdmin) return;
  if (event.departmentId && principal.departmentPermissions.has(event.departmentId)) {
    const g = principal.departmentPermissions.get(event.departmentId);
    if (g.has('payment:configure') || g.has('payment:read_assigned') || g.has('event:update') || g.has('*')) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const g = principal.eventPermissions.get(event.id);
    if (g.has('payment:configure') || g.has('payment:read_assigned') || g.has('*')) return;
  }
  throw new NotFoundError('Event not found');
}

/**
 * Read access to participant PAYMENT DATA (amounts, references, submissions,
 * proofs).
 *
 * SEC-1/SEC-4 (security audit): this must NOT be satisfied by
 * `payment:configure`. Configuring an event's fee is a different capability from
 * reading a participant's proof-of-payment. Only `payment:read_assigned` — held
 * by the PAYMENT_VERIFIER event assignment and Super Admin — qualifies, per
 * ROLE-PERMISSIONS §4.4 and decision D-F.
 */
function assertCanRead(principal, event) {
  if (principal.isSuperAdmin) return;
  if (event.departmentId && principal.departmentPermissions.has(event.departmentId)) {
    const g = principal.departmentPermissions.get(event.departmentId);
    if (g.has('payment:read_assigned') || g.has('*')) return;
  }
  if (principal.eventPermissions.has(event.id)) {
    const g = principal.eventPermissions.get(event.id);
    if (g.has('payment:read_assigned') || g.has('*')) return;
  }
  throw new NotFoundError('Event not found');
}

function serializeConfig(config, methods) {
  return {
    eventId: config.eventId,
    isPaid: config.isPaid,
    feeAmount: config.feeAmount.toString(),
    currency: config.currency,
    paymentDeadline: config.paymentDeadline,
    proofRequired: config.proofRequired,
    instructions: config.instructions,
    methods: methods.map((m) => ({
      id: m.id,
      method: m.method,
      receiverAccount: m.receiverAccount,
      accountType: m.accountType,
      isEnabled: m.isEnabled,
      instructions: m.instructions,
    })),
  };
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export async function getPaymentConfig(principal, eventId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertCanReadConfig(principal, event);

  const config = await prisma.eventPaymentConfig.findUnique({
    where: { eventId },
    include: { methods: { orderBy: { method: 'asc' } } },
  });
  if (!config) throw new NotFoundError('Payment configuration not found for this event');
  return serializeConfig(config, config.methods);
}

export async function putPaymentConfig(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertCanManage(principal, event);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.eventPaymentConfig.findUnique({ where: { eventId } });
    const data = {
      isPaid: input.isPaid,
      feeAmount: input.feeAmount,
      currency: input.currency,
      paymentDeadline: input.paymentDeadline ?? null,
      proofRequired: input.proofRequired,
      instructions: input.instructions ?? null,
    };

    const config = await tx.eventPaymentConfig.upsert({
      where: { eventId },
      update: data,
      create: { eventId, ...data },
      include: { methods: { orderBy: { method: 'asc' } } },
    });

    // A free event's registrations become WAIVED; a newly-paid event keeps the
    // existing payment status of registrations (never silently confirmed).
    if (!input.isPaid) {
      await tx.registration.updateMany({
        where: { eventId, paymentStatus: 'UNPAID' },
        data: { paymentStatus: 'WAIVED' },
      });
    }

    await recordAudit(
      {
        actorId: principal.userId,
        action: 'payment.config.update',
        targetType: 'event',
        targetId: eventId,
        before: existing ? { isPaid: existing.isPaid, feeAmount: existing.feeAmount.toString() } : null,
        after: { isPaid: config.isPaid, feeAmount: config.feeAmount.toString() },
        ip,
      },
      tx,
    );

    return serializeConfig(config, config.methods);
  });
}

export async function upsertMethodAccount(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertCanManage(principal, event);

  const config = await prisma.eventPaymentConfig.findUnique({ where: { eventId } });
  if (!config) throw new NotFoundError('Configure payments for the event first');

  return prisma.$transaction(async (tx) => {
    const account = await tx.paymentMethodAccount.upsert({
      where: { configId_method: { configId: config.id, method: input.method } },
      update: {
        receiverAccount: input.receiverAccount,
        accountType: input.accountType ?? null,
        isEnabled: input.isEnabled ?? true,
        instructions: input.instructions ?? null,
      },
      create: {
        configId: config.id,
        method: input.method,
        receiverAccount: input.receiverAccount,
        accountType: input.accountType ?? null,
        isEnabled: input.isEnabled ?? true,
        instructions: input.instructions ?? null,
      },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'payment.method_account.upsert', targetType: 'event', targetId: eventId, after: { method: account.method, isEnabled: account.isEnabled }, ip },
      tx,
    );
    return account;
  });
}

export async function deleteMethodAccount(principal, configId, accountId, { ip } = {}) {
  const prisma = getPrisma();
  const config = await prisma.eventPaymentConfig.findUnique({
    where: { id: configId },
    select: { id: true, eventId: true, event: { select: { departmentId: true } } },
  });
  if (!config) throw new NotFoundError('Payment configuration not found');
  assertCanManage(principal, { id: config.eventId, departmentId: config.event.departmentId });

  const account = await prisma.paymentMethodAccount.findFirst({ where: { id: accountId, configId } });
  if (!account) throw new NotFoundError('Method account not found');

  await prisma.paymentMethodAccount.delete({ where: { id: accountId } });
  await recordAudit(
    { actorId: principal.userId, action: 'payment.method_account.delete', targetType: 'event', targetId: config.eventId, before: { method: account.method }, ip },
    prisma,
  );
}

// ---------------------------------------------------------------------------
// Participant submission
// ---------------------------------------------------------------------------

/**
 * Pre-check for a duplicate transaction reference.
 *
 * D-A was resolved to a GLOBAL scope per (method, reference_normalized): a real
 * MFS/bank reference identifies exactly one transaction, so the same reference
 * can never legitimately appear on two submissions in any event. The database
 * unique index `payment_reference_unique` is the authoritative guard; this
 * pre-check only produces a friendlier error before the insert.
 *
 * Returns { suspicious, existingMethod } when the reference exists under a
 * DIFFERENT method (a provider-format collision the caller must treat as a
 * conflict as well).
 */
async function assertReferenceNotDuplicate(prisma, eventId, method, normalized, excludeSubmissionId = null) {
  void eventId;
  const existing = await prisma.paymentSubmission.findFirst({
    where: {
      referenceNormalized: normalized,
      ...(excludeSubmissionId ? { id: { not: excludeSubmissionId } } : {}),
      // A rejected submission's reference is not claimed and may be corrected.
      status: { notIn: ['REJECTED'] },
    },
    select: { id: true, method: true },
  });

  if (existing) {
    if (existing.method === method) {
      throw new ConflictError('This transaction reference has already been submitted', 'duplicate_payment_reference');
    }
    return { suspicious: true, existingMethod: existing.method };
  }
  return { suspicious: false };
}

export async function submitPayment(userId, registrationId, input, { ip } = {}) {
  const prisma = getPrisma();

  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true, userId: true, eventId: true, paymentStatus: true, status: true,
      event: { select: { id: true, startAt: true, status: true } },
    },
  });

  // Ownership: the registration must belong to the authenticated caller.
  if (!registration || registration.userId !== userId) {
    throw new NotFoundError('Registration not found');
  }

  // A cancelled / rejected / withdrawn registration can no longer accept a
  // payment. Without this guard a participant could cancel, then still submit
  // payment on the dead registration.
  if (!PAYMENT_ELIGIBLE_REGISTRATION_STATUSES.includes(registration.status)) {
    throw new ConflictError(
      `Cannot submit payment for a registration in ${registration.status} status`,
      'invalid_transition',
    );
  }
  if (registration.event.status === 'CANCELLED' || registration.event.status === 'ARCHIVED') {
    throw new ConflictError(
      `Cannot submit payment for an event in ${registration.event.status} status`,
      'invalid_transition',
    );
  }

  const config = await prisma.eventPaymentConfig.findUnique({
    where: { eventId: registration.eventId },
    include: { methods: true },
  });
  if (!config) throw new UnprocessableError('This event does not accept payment submissions', 'not_paid_event');
  if (!config.isPaid) throw new UnprocessableError('This event is free; no payment is required', 'not_paid_event');

  // Payment window.
  const now = Date.now();
  const startAt = new Date(registration.event.startAt).getTime();
  const deadline = config.paymentDeadline ? new Date(config.paymentDeadline).getTime() : startAt;
  if (now > deadline) throw new UnprocessableError('The payment window has closed', 'payment_window_closed');

  // Status must permit a new submission (not already VERIFIED/under review).
  if (!SUBMITTABLE_FROM.includes(registration.paymentStatus)) {
    throw new ConflictError(
      `Cannot submit payment while status is ${registration.paymentStatus}`,
      'invalid_transition',
    );
  }

  // Method must be enabled for this event.
  const account = config.methods.find((m) => m.method === input.method && m.isEnabled);
  if (!account) {
    throw new UnprocessableError(
      `Payment method ${input.method} is not enabled for this event`,
      'payment_method_unavailable',
    );
  }
  // Bank is only available when explicitly enabled (it is, if the account exists).
  if (input.method === 'BANK' && !account.isEnabled) {
    throw new UnprocessableError('Bank transfer is not enabled for this event', 'payment_method_unavailable');
  }

  // Amount must match the configured fee exactly (D-C default: exact match).
  const fee = Number(config.feeAmount);
  if (Number(input.amount) !== fee) {
    throw new UnprocessableError(`Amount must equal the event fee of ${fee} BDT`, 'amount_mismatch');
  }

  // Reference normalization + duplicate detection.
  //
  // The pre-check gives a friendly error; the DATABASE UNIQUE INDEX
  // (`payment_reference_unique` on (method, reference_normalized)) is the
  // authoritative guard against two concurrent submissions of the same
  // reference. D-A was resolved to a global scope: a real transaction reference
  // identifies exactly one transaction.
  const normalized = normalizeReference(input.reference);
  if (!isValidReference(normalized)) {
    throw new UnprocessableError('Transaction reference format is invalid', 'invalid_reference');
  }
  const dup = await assertReferenceNotDuplicate(prisma, registration.eventId, input.method, normalized);
  if (dup.suspicious) {
    // The same reference on a different method is now also a hard conflict: it
    // cannot legitimately identify two transactions.
    await recordAudit({
      actorId: userId,
      action: 'payment.reference.cross_method_conflict',
      targetType: 'registration',
      targetId: registrationId,
      after: { method: input.method, existingMethod: dup.existingMethod },
      ip,
    });
    throw new ConflictError(
      'This transaction reference has already been submitted',
      'duplicate_payment_reference',
    );
  }

  // Proof: required if configured; must be an owned, PAYMENT_PROOF media asset.
  let proofMediaId = null;
  if (config.proofRequired || input.proofMediaId) {
    if (!input.proofMediaId) {
      throw new UnprocessableError('Payment proof is required for this event', 'proof_required');
    }
    const asset = await getOwnedMedia(userId, input.proofMediaId);
    if (asset.purpose !== 'PAYMENT_PROOF') {
      throw new UnprocessableError('The supplied file is not a payment proof', 'invalid_proof');
    }
    proofMediaId = asset.id;
  }

  return prisma.$transaction(async (tx) => {
    let submission;
    try {
      submission = await tx.paymentSubmission.create({
        data: {
          registrationId,
          method: input.method,
          amount: input.amount,
          senderAccount: input.senderAccount ?? null,
          receiverAccount: input.receiverAccount ?? account.receiverAccount,
          referenceRaw: input.reference,
          referenceNormalized: normalized,
          paidAt: input.paidAt ?? null,
          proofMediaId,
          note: input.note ?? null,
          status: 'SUBMITTED',
          submittedAt: new Date(),
        },
      });
    } catch (err) {
      // Concurrent submission of the same reference: the unique index is the
      // authoritative guard (see payment_reference_unique).
      if (err?.code === 'P2002' || /payment_reference_unique/.test(err?.message ?? '')) {
        throw new ConflictError('This transaction reference has already been submitted', 'duplicate_payment_reference');
      }
      throw err;
    }

    await tx.registration.update({ where: { id: registrationId }, data: { paymentStatus: 'SUBMITTED' } });

    await recordAudit(
      {
        actorId: userId,
        action: 'payment.submit',
        targetType: 'registration',
        targetId: registrationId,
        after: { submissionId: submission.id, method: submission.method, amount: submission.amount.toString() },
        ip,
      },
      tx,
    );

    return {
      id: submission.id,
      registrationId,
      method: submission.method,
      amount: submission.amount.toString(),
      referenceNormalized: submission.referenceNormalized,
      status: submission.status,
      submittedAt: submission.submittedAt,
      // Explicit: this is a manual submission awaiting human review.
      reviewRequired: true,
    };
  });
}

export async function listSubmissionsForRegistration(principal, registrationId) {
  const prisma = getPrisma();
  const reg = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: { id: true, userId: true, eventId: true, event: { select: { departmentId: true } } },
  });
  if (!reg) throw new NotFoundError('Registration not found');

  const isOwner = reg.userId === principal.userId;
  if (!isOwner) assertCanRead(principal, { id: reg.eventId, departmentId: reg.event.departmentId });

  const rows = await prisma.paymentSubmission.findMany({
    where: { registrationId },
    orderBy: [{ submittedAt: 'desc' }],
    select: {
      id: true, method: true, amount: true, status: true, submittedAt: true, reviewedAt: true,
      referenceRaw: true, referenceNormalized: true, note: true,
      proof: { select: { id: true } },
      reviews: { select: { decision: true, reason: true, createdAt: true } },
    },
  });
  return rows;
}

export async function listEventSubmissions(principal, eventId, query) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  assertCanRead(principal, event);

  const { page, limit, skip, take } = getPagination(query);
  const where = { registration: { eventId } };
  if (query.status) where.status = query.status;
  if (query.method) where.method = query.method;

  const [total, rows] = await prisma.$transaction([
    prisma.paymentSubmission.count({ where }),
    prisma.paymentSubmission.findMany({
      where,
      orderBy: buildOrderBy(query.sort, SORTABLE, { defaultSort: '-submittedAt' }) ?? [{ submittedAt: 'desc' }],
      skip,
      take,
      select: {
        id: true, registrationId: true, method: true, amount: true, status: true, submittedAt: true,
        referenceNormalized: true,
        registration: { select: { user: { select: { id: true, fullName: true, email: true } } } },
      },
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function getSubmission(principal, id) {
  const prisma = getPrisma();
  const sub = await prisma.paymentSubmission.findUnique({
    where: { id },
    select: {
      id: true, registrationId: true, method: true, amount: true, status: true, submittedAt: true,
      referenceRaw: true, referenceNormalized: true, senderAccount: true, receiverAccount: true,
      paidAt: true, note: true,
      proof: { select: { id: true, purpose: true, isPrivate: true } },
      registration: { select: { userId: true, eventId: true, event: { select: { departmentId: true } } } },
    },
  });
  if (!sub) throw new NotFoundError('Payment submission not found');

  const isOwner = sub.registration.userId === principal.userId;
  if (!isOwner) assertCanRead(principal, { id: sub.registration.eventId, departmentId: sub.registration.event.departmentId });
  return sub;
}

/**
 * Access to the private proof file. Owner or authorized staff only. Returns
 * metadata, never a public URL.
 */
export async function getProofForSubmission(principal, submissionId) {
  const prisma = getPrisma();
  const sub = await prisma.paymentSubmission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      proof: { select: { id: true, cloudinaryPublicId: true, resourceType: true, format: true, bytes: true, isPrivate: true } },
      registration: { select: { userId: true, eventId: true, event: { select: { departmentId: true } } } },
    },
  });
  if (!sub) throw new NotFoundError('Payment submission not found');
  if (!sub.proof) throw new NotFoundError('This submission has no proof file');

  const isOwner = sub.registration.userId === principal.userId;
  if (!isOwner) {
    assertCanRead(principal, { id: sub.registration.eventId, departmentId: sub.registration.event.departmentId });
    await recordAudit({
      actorId: principal.userId,
      action: 'payment.proof.access',
      targetType: 'registration',
      targetId: sub.registration.eventId,
      after: { submissionId },
    });
  }

  // A signed URL would be produced by Cloudinary here. Without credentials we
  // return the private asset descriptor only (never a public link).
  return {
    mediaId: sub.proof.id,
    isPrivate: true,
    resourceType: sub.proof.resourceType,
    format: sub.proof.format,
    bytes: sub.proof.bytes,
    url: null,
    note: 'Private asset. A short-lived signed URL is issued only when managed storage is configured.',
  };
}

export { PAYMENT_METHODS };
