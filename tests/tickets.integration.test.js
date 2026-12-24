import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { waitForCondition } from './helpers/wait.js';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  deptAdmin: 'tk-deptadmin@kyau.edu.bd',
  organizer: 'tk-organizer@kyau.edu.bd',
  verifier: 'tk-verifier@kyau.edu.bd',
  payer: 'tk-payer@kyau.edu.bd',
  other: 'tk-other@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'TK Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.ticket.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eventIds } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'TK Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'tk-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['TKD1'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'tk-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'TK Dept', code: 'TKD1' } });
  ids.d1 = d1.id;

  const mk = async (email, name) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId: d1.id },
    });
  const da = await mk(EMAILS.deptAdmin, 'TK DeptAdmin');
  const org = await mk(EMAILS.organizer, 'TK Organizer');
  const ver = await mk(EMAILS.verifier, 'TK Verifier');
  const payer = await mk(EMAILS.payer, 'TK Payer');
  const other = await mk(EMAILS.other, 'TK Other');
  Object.assign(ids, { deptAdmin: da.id, organizer: org.id, verifier: ver.id, payer: payer.id, other: other.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  for (const u of [ver, payer, other]) {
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

/** Event that auto-approves (so a free registration confirms immediately). */
async function makeFreeEvent({ requiresApproval = false } = {}) {
  const now = Date.now();
  const event = await prisma.event.create({
    data: {
      title: `TK Test ${Math.random().toString(36).slice(2, 8)}`,
      slug: `tk-test-${Math.random().toString(36).slice(2, 9)}`,
      description: 'ticket test event',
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
  await prisma.eventPaymentConfig.create({ data: { eventId: event.id, isPaid: false, feeAmount: 0 } });
  return event;
}

async function registerFor(userId, eventId) {
  const token = await helpers.token(userId);
  return request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send({});
}

suite('Tickets integration (real DB)', () => {
  it('issues a ticket automatically when a free registration confirms', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    expect(reg.status).toBe(201);
    expect(reg.body.data.status).toBe('CONFIRMED');

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    expect(ticket).not.toBeNull();
    expect(ticket.status).toBe('ACTIVE');
    expect(ticket.eventId).toBe(event.id);
  });

  it('does NOT issue a ticket for an unconfirmed registration', async () => {
    const event = await makeFreeEvent({ requiresApproval: true });
    const reg = await registerFor(ids.payer, event.id);
    expect(reg.body.data.status).toBe('PENDING');

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    expect(ticket).toBeNull();

    // Requesting the ticket directly is refused.
    const token = await helpers.token(ids.payer);
    const res = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('registration_not_confirmed');
  });

  it('returns the fixed signed QR token to the owner with no PII and no hash', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    const token = await helpers.token(ids.payer);

    const res = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.token).toMatch(
      /^t1\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\d+\.[A-Za-z0-9_-]{43}$/i,
    );
    expect(res.body.data.qrPayload).toBe(res.body.data.token);

    const body = JSON.stringify(res.body).toLowerCase();
    // No personal data, no payment data, no stored hash.
    expect(body).not.toContain('tokenhash');
    expect(body).not.toContain(EMAILS.payer);
    expect(body).not.toContain('bkash');
    expect(body).not.toContain('paid');

    const dbTicket = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    // The returned QR token is derived from the ticket row, not the stored hash.
    expect(res.body.data.token).not.toBe(dbTicket.tokenHash);
    expect(dbTicket.tokenHash).toMatch(/^[a-f0-9]{64}$/);

    // Same deterministic token used for the ticket email.
    const { ticketQrTokenForTicket } = await import('../src/modules/attendance/tickets.service.js');
    expect(res.body.data.token).toBe(ticketQrTokenForTicket(dbTicket));
  });

  it('binds the ticket to exactly one event and registration', async () => {
    const eventA = await makeFreeEvent();
    const eventB = await makeFreeEvent();
    const regA = await registerFor(ids.payer, eventA.id);
    const regB = await registerFor(ids.payer, eventB.id);
    const token = await helpers.token(ids.payer);

    const ticketA = await request(app).get(`/api/v1/registrations/${regA.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);
    const ticketB = await request(app).get(`/api/v1/registrations/${regB.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);

    expect(ticketA.body.data.eventId).toBe(eventA.id);
    expect(ticketB.body.data.eventId).toBe(eventB.id);
    // Independent tokens.
    expect(ticketA.body.data.token).not.toBe(ticketB.body.data.token);
  });

  it('does not disclose another user\'s ticket (404)', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    const otherToken = await helpers.token(ids.other);
    const res = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${otherToken}`);
    expect(res.status).toBe(404);
  });

  it('returns the same fixed QR token on re-fetch (the student cannot change it)', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    const token = await helpers.token(ids.payer);

    const first = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);
    const before = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    const second = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${token}`);
    const after = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });

    expect(first.body.data.ticketId).toBe(second.body.data.ticketId);
    expect(first.body.data.token).toBe(second.body.data.token);
    expect(first.body.data.qrPayload).toBe(second.body.data.qrPayload);
    expect(after.tokenHash).toBe(before.tokenHash);
  });

  it('staff can reissue, which revokes the old ticket and preserves the chain', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    const ownerToken = await helpers.token(ids.payer);
    const first = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${ownerToken}`);

    // Organizer needs event:update — assign them on the event.
    await prisma.eventAssignment.create({ data: { eventId: event.id, userId: ids.organizer, assignmentType: 'ORGANIZER' } });

    const staffToken = await helpers.token(ids.organizer);
    const reissued = await request(app)
      .post(`/api/v1/tickets/${first.body.data.ticketId}/reissue`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(reissued.status).toBe(200);
    expect(reissued.body.data.ticketId).not.toBe(first.body.data.ticketId);
    expect(reissued.body.data.token).not.toBe(first.body.data.token);

    const oldTicket = await prisma.ticket.findUnique({ where: { id: first.body.data.ticketId } });
    expect(oldTicket.status).toBe('REVOKED');
    expect(oldTicket.revokedAt).toBeTruthy();

    const newTicket = await prisma.ticket.findUnique({ where: { id: reissued.body.data.ticketId } });
    expect(newTicket.status).toBe('ACTIVE');
    expect(newTicket.reissuedFromId).toBe(oldTicket.id);

    // The new ticket is emailed even though the first one already was.
    const emailed = await waitForCondition(async () => {
      const mail = await prisma.emailOutbox.findUnique({ where: { dedupeKey: `ticket:${newTicket.registrationId}` } });
      return mail !== null && mail.nextAttemptAt >= newTicket.issuedAt;
    });
    expect(emailed).toBe(true);

    // Two rows exist for this registration (revoked + active).
    const all = await prisma.ticket.findMany({ where: { registrationId: reg.body.data.id } });
    expect(all.length).toBe(2);
    expect(all.filter((t) => t.status === 'ACTIVE').length).toBe(1);
  });

  it('a student cannot reissue a ticket (403)', async () => {
    const event = await makeFreeEvent();
    const reg = await registerFor(ids.payer, event.id);
    const ownerToken = await helpers.token(ids.payer);
    const t = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set('Authorization', `Bearer ${ownerToken}`);

    const res = await request(app)
      .post(`/api/v1/tickets/${t.body.data.ticketId}/reissue`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(res.status).toBe(403);
  });

  it('a paid registration gets a ticket only after payment is verified', async () => {
    const now = Date.now();
    const event = await prisma.event.create({
      data: {
        title: `TK Test Paid ${Math.random().toString(36).slice(2, 8)}`,
        slug: `tk-test-paid-${Math.random().toString(36).slice(2, 9)}`,
        description: 'paid',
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
    const config = await prisma.eventPaymentConfig.create({
      data: { eventId: event.id, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false, paymentDeadline: new Date(now + 5 * 864e5) },
    });
    await prisma.paymentMethodAccount.create({ data: { configId: config.id, method: 'BKASH', receiverAccount: '01812345678' } });
    await prisma.eventAssignment.create({ data: { eventId: event.id, userId: ids.verifier, assignmentType: 'PAYMENT_VERIFIER' } });

    const reg = await registerFor(ids.payer, event.id);
    expect(reg.body.data.paymentStatus).toBe('UNPAID');
    // Not confirmed, so no ticket yet.
    expect(await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } })).toBeNull();

    const payerToken = await helpers.token(ids.payer);
    const sub = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/payments`)
      .set('Authorization', `Bearer ${payerToken}`)
      .send({ method: 'BKASH', amount: 500, reference: 'TK-PAID-1' });
    expect(sub.status).toBe(201);
    // Still no ticket (unverified).
    expect(await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } })).toBeNull();

    const verToken = await helpers.token(ids.verifier);
    const verify = await request(app).post(`/api/v1/payment-submissions/${sub.body.data.id}/verify`).set('Authorization', `Bearer ${verToken}`).send({});
    expect(verify.status).toBe(200);
    expect(verify.body.data.registration.status).toBe('CONFIRMED');

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    expect(ticket).not.toBeNull();
    expect(ticket.status).toBe('ACTIVE');
  });

  it('token hashes are unique across tickets', async () => {
    const event = await makeFreeEvent();
    const r1 = await registerFor(ids.payer, event.id);
    const r2 = await registerFor(ids.other, event.id);
    await prisma.ticket.findFirst({ where: { registrationId: r1.body.data.id } });
    await prisma.ticket.findFirst({ where: { registrationId: r2.body.data.id } });

    const tickets = await prisma.ticket.findMany({ where: { eventId: event.id } });
    const hashes = new Set(tickets.map((t) => t.tokenHash));
    expect(hashes.size).toBe(tickets.length);
  });
});
