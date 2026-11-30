import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  deptAdmin: 'pay-deptadmin@kyau.edu.bd',
  organizer: 'pay-organizer@kyau.edu.bd',
  payer: 'pay-payer@kyau.edu.bd',
  other: 'pay-other@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'PAY Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eventIds } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.mediaAsset.deleteMany({ where: { owner: { email: { startsWith: 'pay-' } } } });
  await prisma.event.deleteMany({ where: { title: { startsWith: 'PAY Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'pay-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['PAYD1'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'pay-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'PAY Dept', code: 'PAYD1' } });
  ids.d1 = d1.id;

  const mk = async (email, name) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId: d1.id },
    });

  const da = await mk(EMAILS.deptAdmin, 'PAY DeptAdmin');
  const org = await mk(EMAILS.organizer, 'PAY Organizer');
  const payer = await mk(EMAILS.payer, 'PAY Payer');
  const other = await mk(EMAILS.other, 'PAY Other');
  Object.assign(ids, { deptAdmin: da.id, organizer: org.id, payer: payer.id, other: other.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  for (const u of [payer, other]) {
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

async function makePaidEvent({ deadlineOffsetMs = 5 * 864e5, requiresApproval = false } = {}) {
  const now = Date.now();
  const event = await prisma.event.create({
    data: {
      title: `PAY Test ${Math.random().toString(36).slice(2, 8)}`,
      slug: `pay-test-${Math.random().toString(36).slice(2, 9)}`,
      description: 'Payment test event',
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
    data: {
      eventId: event.id,
      isPaid: true,
      feeAmount: 500,
      currency: 'BDT',
      proofRequired: true,
      paymentDeadline: new Date(Date.now() + deadlineOffsetMs),
    },
  });
  await prisma.paymentMethodAccount.create({
    data: { configId: config.id, method: 'BKASH', receiverAccount: '01812345678', isEnabled: true },
  });
  await prisma.paymentMethodAccount.create({
    data: { configId: config.id, method: 'NAGAD', receiverAccount: '01912345678', isEnabled: true },
  });
  return { event, config };
}

async function registerAndGet(userId, eventId) {
  const token = await helpers.token(userId);
  const res = await request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send({});
  return { status: res.status, body: res.body };
}

async function uploadProof(token, { buffer, filename, contentType }) {
  return request(app)
    .post('/api/v1/media/uploads')
    .set('Authorization', `Bearer ${token}`)
    .field('purpose', 'PAYMENT_PROOF')
    .attach('file', buffer, { filename, contentType });
}

suite('Payments integration (real DB)', () => {
  it('configures a paid event and lists method accounts', async () => {
    const { event, config } = await makePaidEvent();
    const token = await helpers.token(ids.deptAdmin);

    const res = await request(app).get(`/api/v1/events/${event.id}/payment-config`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.isPaid).toBe(true);
    expect(res.body.data.feeAmount).toBe('500');
    expect(res.body.data.methods.map((m) => m.method).sort()).toEqual(['BKASH', 'NAGAD']);
    expect(config.id).toBeTruthy();
  });

  it('rejects a paid config with zero fee (400)', async () => {
    const { event } = await makePaidEvent();
    const token = await helpers.token(ids.deptAdmin);
    const res = await request(app)
      .put(`/api/v1/events/${event.id}/payment-config`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isPaid: true, feeAmount: 0 });
    expect(res.status).toBe(400);
  });

  it('a student cannot configure payments (403)', async () => {
    const { event } = await makePaidEvent();
    const token = await helpers.token(ids.payer);
    const res = await request(app)
      .put(`/api/v1/events/${event.id}/payment-config`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isPaid: true, feeAmount: 500 });
    expect(res.status).toBe(403);
  });

  it('submits a valid payment with proof and moves registration to SUBMITTED', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    expect(reg.status).toBe(201);
    expect(reg.body.data.paymentStatus).toBe('UNPAID');

    const token = await helpers.token(ids.payer);
    const upload = await uploadProof(token, { buffer: Buffer.from('fake-png-bytes'), filename: 'proof.png', contentType: 'image/png' });
    expect(upload.status).toBe(201);
    expect(upload.body.data.purpose).toBe('PAYMENT_PROOF');
    expect(upload.body.data.isPrivate).toBe(true);

    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        method: 'BKASH',
        amount: 500,
        reference: ' 8n7a2-bxyz ',
        senderAccount: '01711111111',
        proofMediaId: upload.body.data.id,
        note: 'Paid',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.referenceNormalized).toBe('8N7A2BXYZ');
    expect(res.body.data.status).toBe('SUBMITTED');
    expect(res.body.data.reviewRequired).toBe(true);

    const after = await prisma.registration.findUnique({ where: { id: reg.body.data.id } });
    expect(after.paymentStatus).toBe('SUBMITTED');
    // Registration is NOT confirmed by submitting payment.
    expect(after.status).not.toBe('CONFIRMED');
  });

  it('rejects a submission from a non-owner (404)', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const otherToken = await helpers.token(ids.other);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ method: 'BKASH', amount: 500, reference: 'OWNER123' });
    expect(res.status).toBe(404);
  });

  it('rejects a disabled/unknown method (422)', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'ROCKET', amount: 500, reference: 'METHOD123' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('payment_method_unavailable');
  });

  it('rejects an amount that does not match the fee (422)', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const upload = await uploadProof(token, { buffer: Buffer.from('x'), filename: 'p.png', contentType: 'image/png' });

    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 400, reference: 'AMOUNT123', proofMediaId: upload.body.data.id });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('amount_mismatch');
  });

  it('rejects a submission after the payment deadline (422)', async () => {
    const { event } = await makePaidEvent({ deadlineOffsetMs: -864e5 });
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'LATE1234' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('payment_window_closed');
  });

  it('requires proof when the event demands it (422)', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'NOPROOF1' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('proof_required');
  });

  it('rejects a duplicate reference on the same event (409)', async () => {
    const { event } = await makePaidEvent();
    const regA = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const upload = await uploadProof(token, { buffer: Buffer.from('x'), filename: 'p.png', contentType: 'image/png' });

    const first = await request(app)
      .post(`/api/v1/registrations/${regA.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'DUPLICATE-1', proofMediaId: upload.body.data.id });
    expect(first.status).toBe(201);

    // Same reference, same event, different participant.
    const regB = await registerAndGet(ids.other, event.id);
    const otherToken = await helpers.token(ids.other);
    const upload2 = await uploadProof(otherToken, { buffer: Buffer.from('y'), filename: 'p.png', contentType: 'image/png' });
    const dup = await request(app)
      .post(`/api/v1/registrations/${regB.body.data.id}/payments`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ method: 'BKASH', amount: 500, reference: 'duplicate_1', proofMediaId: upload2.body.data.id });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('duplicate_payment_reference');
  });

  it('rejects an unsafe file upload (400) and a spoofed extension', async () => {
    const token = await helpers.token(ids.payer);

    const exe = await uploadProof(token, { buffer: Buffer.from('MZ'), filename: 'virus.exe', contentType: 'application/octet-stream' });
    expect(exe.status).toBe(400);

    // Spoofed mime but dangerous extension is rejected by extension check.
    const spoof = await uploadProof(token, { buffer: Buffer.from('MZ'), filename: 'payload.exe', contentType: 'image/png' });
    expect(spoof.status).toBe(400);
  });

  it('rejects an oversized file (400)', async () => {
    const token = await helpers.token(ids.payer);
    const big = Buffer.alloc(6 * 1024 * 1024, 1); // 6MB > 5MB
    const res = await uploadProof(token, { buffer: big, filename: 'big.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });

  it('preserves submission history across resubmission', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const up = await uploadProof(token, { buffer: Buffer.from('x'), filename: 'p.png', contentType: 'image/png' });

    const first = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'FIRST-REF', proofMediaId: up.body.data.id });
    expect(first.status).toBe(201);

    // Requests a resubmission (simulating verifier action directly in DB, since
    // review endpoints are the next prompt).
    await prisma.registration.update({ where: { id: reg.body.data.id }, data: { paymentStatus: 'RESUBMISSION_REQUIRED' } });

    const second = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'SECOND-REF', proofMediaId: up.body.data.id });
    expect(second.status).toBe(201);

    const list = await request(app)
      .get(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBe(2); // history preserved
  });

  it('rejects submission for a free event (422)', async () => {
    const now = Date.now();
    const event = await prisma.event.create({
      data: {
        title: `PAY Test Free ${Math.random().toString(36).slice(2, 8)}`,
        slug: `pay-test-free-${Math.random().toString(36).slice(2, 9)}`,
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

    const reg = await registerAndGet(ids.payer, event.id);
    expect(reg.body.data.paymentStatus).toBe('WAIVED');

    const token = await helpers.token(ids.payer);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'FREE1234' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('not_paid_event');
  });

  it('proof access is owner-or-staff only; never a public URL', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const up = await uploadProof(token, { buffer: Buffer.from('x'), filename: 'p.png', contentType: 'image/png' });
    const sub = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'PROOF-REF', proofMediaId: up.body.data.id });

    const owner = await request(app).get(`/api/v1/payment-submissions/${sub.body.data.id}/proof`).set('Authorization', `Bearer ${token}`);
    expect(owner.status).toBe(200);
    expect(owner.body.data.url).toBeNull();
    expect(owner.body.data.isPrivate).toBe(true);

    // Another student cannot read the proof.
    const otherToken = await helpers.token(ids.other);
    const denied = await request(app).get(`/api/v1/payment-submissions/${sub.body.data.id}/proof`).set('Authorization', `Bearer ${otherToken}`);
    expect([403, 404]).toContain(denied.status);
  });

  it('does not claim automatic verification anywhere in the submission response', async () => {
    const { event } = await makePaidEvent();
    const reg = await registerAndGet(ids.payer, event.id);
    const token = await helpers.token(ids.payer);
    const up = await uploadProof(token, { buffer: Buffer.from('x'), filename: 'p.png', contentType: 'image/png' });
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'BKASH', amount: 500, reference: 'MANUAL-REF', proofMediaId: up.body.data.id });

    const body = JSON.stringify(res.body).toLowerCase();
    expect(body).not.toContain('verified');
    expect(body).not.toContain('automatic');
    expect(res.body.data.reviewRequired).toBe(true);
  });
});
