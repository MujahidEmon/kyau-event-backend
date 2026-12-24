import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'prv-super@kyau.edu.bd',
  deptAdmin: 'prv-deptadmin@kyau.edu.bd',
  verifier: 'prv-verifier@kyau.edu.bd',
  organizer: 'prv-organizer@kyau.edu.bd',
  payer: 'prv-payer@kyau.edu.bd',
  student: 'prv-student@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'PRV Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eventIds } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.mediaAsset.deleteMany({ where: { owner: { email: { startsWith: 'prv-' } } } });
  await prisma.event.deleteMany({ where: { title: { startsWith: 'PRV Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'prv-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['PRVD1'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'prv-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma();
  app = createApp();
  helpers = {
    token: async (userId) => {
      const u = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
      return signAccessToken({ userId, tokenVersion: u.tokenVersion });
    },
  };

  await cleanup();

  const d1 = await prisma.department.create({ data: { name: 'PRV Dept', code: 'PRVD1' } });
  ids.d1 = d1.id;

  const mk = async (email, name) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId: d1.id },
    });

  const su = await mk(EMAILS.superAdmin, 'PRV Super');
  const da = await mk(EMAILS.deptAdmin, 'PRV DeptAdmin');
  const ver = await mk(EMAILS.verifier, 'PRV Verifier');
  const org = await mk(EMAILS.organizer, 'PRV Organizer');
  const payer = await mk(EMAILS.payer, 'PRV Payer');
  const st = await mk(EMAILS.student, 'PRV Student');
  Object.assign(ids, { superAdmin: su.id, deptAdmin: da.id, verifier: ver.id, organizer: org.id, payer: payer.id, student: st.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: su.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  for (const u of [ver, payer, st]) {
    await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });
  }

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

async function makePaidEvent({ requiresApproval = false } = {}) {
  const now = Date.now();
  const event = await prisma.event.create({
    data: {
      title: `PRV Test ${Math.random().toString(36).slice(2, 8)}`,
      slug: `prv-test-${Math.random().toString(36).slice(2, 9)}`,
      description: 'Review test event',
      categoryId: ids.seminarId,
      departmentId: ids.d1,
      createdById: ids.organizer,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      venue: 'Hall',
      startAt: new Date(now + 10 * 864e5),
      endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5),
      registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 100,
      requiresApproval,
    },
  });
  const config = await prisma.eventPaymentConfig.create({
    data: { eventId: event.id, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false, paymentDeadline: new Date(Date.now() + 5 * 864e5) },
  });
  await prisma.paymentMethodAccount.create({ data: { configId: config.id, method: 'BKASH', receiverAccount: '01812345678' } });
  return event;
}

async function assignVerifier(eventId, userId) {
  await prisma.eventAssignment.create({ data: { eventId, userId, assignmentType: 'PAYMENT_VERIFIER' } });
}

async function registerAndSubmit(userId, eventId, reference) {
  const token = await helpers.token(userId);
  const reg = await request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send({});
  const sub = await request(app)
    .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
    .set('Authorization', `Bearer ${token}`)
    .send({ method: 'BKASH', amount: 500, reference });
  return { token, registration: reg.body.data, submission: sub.body.data, submitStatus: sub.status };
}

async function reviewAs(userId, submissionId, action, body) {
  const token = await helpers.token(userId);
  const req = request(app).post(`/api/v1/payment-submissions/${submissionId}/${action}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req.send({});
}

suite('Payment review integration (real DB)', () => {
  it('a non-verifier cannot verify (403)', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'NONVERIFY1');

    const res = await reviewAs(ids.student, submission.id, 'verify');
    expect(res.status).toBe(403);
  });

  it('a department admin is NOT a verifier by default (D-F, 403)', async () => {
    const event = await makePaidEvent();
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'DEPTADMIN1');
    const res = await reviewAs(ids.deptAdmin, submission.id, 'verify');
    expect(res.status).toBe(403);
  });

  it('an assigned verifier verifies and the registration confirms', async () => {
    const event = await makePaidEvent({ requiresApproval: false });
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'VERIFY-OK-1');
    expect(registration.status).toBe('APPROVED');

    const res = await reviewAs(ids.verifier, submission.id, 'verify', { note: 'matched' });
    expect(res.status).toBe(200);
    expect(res.body.data.submission.status).toBe('VERIFIED');
    // Cascade: approved + verified → CONFIRMED
    expect(res.body.data.registration.status).toBe('CONFIRMED');
    expect(res.body.data.registration.confirmedAt).toBeTruthy();

    const dbReg = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(dbReg.paymentStatus).toBe('VERIFIED');
    expect(dbReg.status).toBe('CONFIRMED');
  });

  it('verifying a payment does NOT confirm a registration still awaiting approval', async () => {
    const event = await makePaidEvent({ requiresApproval: true });
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'PENDING-VERIFY');
    expect(registration.status).toBe('PENDING');

    const res = await reviewAs(ids.verifier, submission.id, 'verify');
    expect(res.status).toBe(200);
    expect(res.body.data.submission.status).toBe('VERIFIED');
    // Registration remains PENDING — payment alone must not confirm it.
    const dbReg = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(dbReg.status).toBe('PENDING');
    expect(dbReg.paymentStatus).toBe('VERIFIED');
  });

  it('an explicit approvePending verifies, confirms, and issues a ticket for a pending registration', async () => {
    const event = await makePaidEvent({ requiresApproval: true });
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'PENDING-CONFIRM');

    const res = await reviewAs(ids.verifier, submission.id, 'verify', { approvePending: true });
    expect(res.status).toBe(200);
    expect(res.body.data.approvedPending).toBe(true);
    expect(res.body.data.registration.status).toBe('CONFIRMED');

    const dbReg = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(dbReg.status).toBe('CONFIRMED');
    expect(dbReg.paymentStatus).toBe('VERIFIED');
    const ticket = await prisma.ticket.findFirst({ where: { registrationId: registration.id, status: 'ACTIVE' } });
    expect(ticket).not.toBeNull();

    const history = await prisma.registrationStatusHistory.findMany({
      where: { registrationId: registration.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.some((row) => row.fromStatus === 'PENDING' && row.toStatus === 'APPROVED')).toBe(true);
    expect(history.some((row) => row.fromStatus === 'APPROVED' && row.toStatus === 'CONFIRMED')).toBe(true);
  });

  it('bulk verify verifies all pending submissions and reports per-item results', async () => {
    const event = await makePaidEvent({ requiresApproval: true });
    await assignVerifier(event.id, ids.verifier);
    const a = await registerAndSubmit(ids.payer, event.id, 'BULK-A');
    const b = await registerAndSubmit(ids.student, event.id, 'BULK-B');

    const token = await helpers.token(ids.verifier);
    const res = await request(app)
      .post(`/api/v1/events/${event.id}/payment-submissions/bulk-verify`)
      .set('Authorization', `Bearer ${token}`)
      .send({ allPending: true, approvePending: true });
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.verified).toBe(2);
    expect(res.body.data.confirmed).toBe(2);
    expect(res.body.data.results.every((row) => row.ok && row.confirmed)).toBe(true);

    const regs = await prisma.registration.findMany({
      where: { id: { in: [a.registration.id, b.registration.id] } },
    });
    expect(regs.every((reg) => reg.status === 'CONFIRMED' && reg.paymentStatus === 'VERIFIED')).toBe(true);

    // Re-running allPending finds nothing left to verify.
    const again = await request(app)
      .post(`/api/v1/events/${event.id}/payment-submissions/bulk-verify`)
      .set('Authorization', `Bearer ${token}`)
      .send({ allPending: true });
    expect(again.status).toBe(200);
    expect(again.body.data.total).toBe(0);
  });

  it('bulk verify rejects callers who are not assigned verifiers (403)', async () => {
    const event = await makePaidEvent();
    const token = await helpers.token(ids.student);
    const res = await request(app)
      .post(`/api/v1/events/${event.id}/payment-submissions/bulk-verify`)
      .set('Authorization', `Bearer ${token}`)
      .send({ allPending: true });
    expect(res.status).toBe(403);
  });

  it('reject requires a reason and keeps the registration unconfirmed', async () => {
    const event = await makePaidEvent({ requiresApproval: false });
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'REJECT-1');

    const noReason = await reviewAs(ids.verifier, submission.id, 'reject', {});
    expect(noReason.status).toBe(400);

    const res = await reviewAs(ids.verifier, submission.id, 'reject', { reason: 'Transaction not found' });
    expect(res.status).toBe(200);
    expect(res.body.data.submission.status).toBe('REJECTED');

    const dbReg = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(dbReg.status).not.toBe('CONFIRMED');
    expect(dbReg.paymentStatus).toBe('REJECTED');
  });

  it('request resubmission allows a new submission without overwriting history', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'RESUB-ONE');

    const res = await reviewAs(ids.verifier, submission.id, 'request-resubmission', { reason: 'Proof unreadable' });
    expect(res.status).toBe(200);
    expect(res.body.data.submission.status).toBe('RESUBMISSION_REQUIRED');

    // New submission is allowed.
    const token = await helpers.token(ids.payer);
    const second = await request(app)
      .post(`/api/v1/registrations/${registration.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'RESUB-TWO' });
    expect(second.status).toBe(201);

    // Both submissions and the decision remain in history.
    const submissions = await prisma.paymentSubmission.findMany({ where: { registrationId: registration.id } });
    expect(submissions.length).toBe(2);
    const reviews = await prisma.paymentReview.findMany({ where: { submissionId: submission.id } });
    expect(reviews.length).toBe(1);
    expect(reviews[0].decision).toBe('REQUEST_RESUBMISSION');

    // Reviewed evidence is preserved untouched.
    const first = submissions.find((s) => s.id === submission.id);
    expect(first.referenceNormalized).toBe('RESUBONE');
    expect(first.status).toBe('RESUBMISSION_REQUIRED');
  });

  it('preserves every decision when a submission is reviewed again after resubmission', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'MULTI-DEC-1');

    await reviewAs(ids.verifier, submission.id, 'reject', { reason: 'wrong sender number' });

    // Resubmit and verify the second submission.
    const reg = await prisma.paymentSubmission.findUnique({ where: { id: submission.id } });
    const token = await helpers.token(ids.payer);
    const second = await request(app)
      .post(`/api/v1/registrations/${reg.registrationId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'MULTI-DEC-2' });
    expect(second.status).toBe(201);

    await reviewAs(ids.verifier, second.body.data.id, 'verify');

    const reviews = await prisma.paymentReview.findMany({
      where: { submission: { registrationId: reg.registrationId } },
      orderBy: { createdAt: 'asc' },
    });
    expect(reviews.map((r) => r.decision)).toEqual(['REJECT', 'VERIFY']);
  });

  it('rejects an invalid transition (verifying twice)', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'TWICE-1');

    const first = await reviewAs(ids.verifier, submission.id, 'verify');
    expect(first.status).toBe(200);

    const second = await reviewAs(ids.verifier, submission.id, 'verify');
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('invalid_transition');
  });

  it('free events bypass verification (422)', async () => {
    const now = Date.now();
    const event = await prisma.event.create({
      data: {
        title: `PRV Test Free ${Math.random().toString(36).slice(2, 8)}`,
        slug: `prv-test-free-${Math.random().toString(36).slice(2, 9)}`,
        description: 'free',
        categoryId: ids.seminarId,
        departmentId: ids.d1,
        createdById: ids.organizer,
        status: 'PUBLISHED',
        visibility: 'PUBLIC',
        venue: 'Hall',
        startAt: new Date(now + 10 * 864e5),
        endAt: new Date(now + 10 * 864e5 + 36e5),
        registrationOpenAt: new Date(now - 864e5),
        registrationCloseAt: new Date(now + 8 * 864e5),
        capacity: 100,
        requiresApproval: false,
      },
    });
    await prisma.eventPaymentConfig.create({ data: { eventId: event.id, isPaid: false, feeAmount: 0 } });
    await assignVerifier(event.id, ids.verifier);

    const token = await helpers.token(ids.payer);
    const reg = await request(app).post(`/api/v1/events/${event.id}/registrations`).set('Authorization', `Bearer ${token}`).send({});
    expect(reg.body.data.paymentStatus).toBe('WAIVED');
    expect(reg.body.data.status).toBe('CONFIRMED'); // free + auto-approved

    // There is no submission to verify, so verification is impossible; craft one
    // to prove the guard: free events short-circuit.
    const sub = await prisma.paymentSubmission.create({
      data: {
        registrationId: reg.body.data.id,
        method: 'BKASH',
        amount: 500,
        referenceRaw: 'FREE-X',
        referenceNormalized: 'FREEX',
        status: 'SUBMITTED',
        submittedAt: new Date(),
      },
    });
    const res = await reviewAs(ids.verifier, sub.id, 'verify');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('free_event');
  });

  it('lists the full review history with reviewer identity and timestamps', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'HISTORY-1');
    await reviewAs(ids.verifier, submission.id, 'reject', { reason: 'blurry proof' });

    const t = await helpers.token(ids.verifier);
    const res = await request(app).get(`/api/v1/payment-submissions/${submission.id}/reviews`).set('Authorization', `Bearer ${t}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.data[0]).toMatchObject({ decision: 'REJECT', reason: 'blurry proof' });
    expect(res.body.data[0].reviewer.id).toBe(ids.verifier);
    expect(res.body.data[0].createdAt).toBeTruthy();
  });

  it('audits sensitive review actions', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'AUDIT-REV');
    await reviewAs(ids.verifier, submission.id, 'verify');

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'payment.review.verify', actorId: ids.verifier },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit.actorId).toBe(ids.verifier);
  });

  it('never mentions automatic gateway verification in a review response', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission } = await registerAndSubmit(ids.payer, event.id, 'NOAUTO-1');
    const res = await reviewAs(ids.verifier, submission.id, 'verify');
    const body = JSON.stringify(res.body).toLowerCase();
    expect(body).not.toContain('automatic');
    expect(body).not.toContain('gateway');
  });

  it('a stale submission cannot be reviewed after a newer resubmission', async () => {
    const event = await makePaidEvent();
    await assignVerifier(event.id, ids.verifier);
    const { submission, registration } = await registerAndSubmit(ids.payer, event.id, 'STALE-1');

    const rejected = await reviewAs(ids.verifier, submission.id, 'reject', { reason: 'wrong reference' });
    expect(rejected.status).toBe(200);

    const payerToken = await helpers.token(ids.payer);
    const second = await request(app)
      .post(`/api/v1/registrations/${registration.id}/payments`)
      .set('Authorization', `Bearer ${payerToken}`)
      .send({ method: 'BKASH', amount: 500, reference: 'STALE-2' });
    expect(second.status).toBe(201);

    // Trying to verify the old rejected submission must fail; only the current
    // submission may move the registration.
    const stale = await reviewAs(ids.verifier, submission.id, 'verify');
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('invalid_transition');

    const dbReg = await prisma.registration.findUnique({ where: { id: registration.id } });
    expect(dbReg.paymentStatus).toBe('SUBMITTED');
    expect(dbReg.status).toBe('APPROVED');
  });
});
