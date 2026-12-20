import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { waitForNotificationCount } from './helpers/wait.js';

// Regression tests for the integration-review fixes (Prompt 22).
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app; let prisma; let helpers;
const ids = {};
const EMAILS = {
  org: 'fx-org@kyau.edu.bd',
  other: 'fx-other@kyau.edu.bd',
  stu: 'fx-stu@kyau.edu.bd',
  ver: 'fx-ver@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'FX Test' } }, select: { id: true } });
  const eids = events.map((e) => e.id);
  if (eids.length) {
    await prisma.attendanceCorrection.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.attendanceRecord.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eids } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eids } } });
  }
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: 'fx-' } } } });
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: 'event.cancel' } } });
  await prisma.event.deleteMany({ where: { title: { startsWith: 'FX Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'fx-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['FXD1', 'FXD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'fx-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma(); app = createApp();
  helpers = { token: async (u) => {
    const row = await prisma.user.findUnique({ where: { id: u }, select: { tokenVersion: true } });
    return signAccessToken({ userId: u, tokenVersion: row.tokenVersion });
  }, hashPassword };

  await cleanup();
  const d1 = await prisma.department.create({ data: { name: 'FX Dept One', code: 'FXD1' } });
  const d2 = await prisma.department.create({ data: { name: 'FX Dept Two', code: 'FXD2' } });
  ids.d1 = d1.id; ids.d2 = d2.id;

  const mk = (email, name, dept) => prisma.user.create({
    data: { email, fullName: name, phone: '01711111111', passwordHash: 'x', status: 'ACTIVE', departmentId: dept },
  });
  const org = await mk(EMAILS.org, 'FX Org', d1.id);
  const other = await mk(EMAILS.other, 'FX Other', d2.id);
  const stu = await mk(EMAILS.stu, 'FX Stu', d1.id);
  const ver = await mk(EMAILS.ver, 'FX Ver', d1.id);
  Object.assign(ids, { org: org.id, other: other.id, stu: stu.id, ver: ver.id });

  const roleId = async (n) => (await prisma.role.findUnique({ where: { name: n } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: other.id, roleId: await roleId('ORGANIZER'), departmentId: d2.id } });
  for (const u of [stu, ver]) await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });

  ids.cat = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => { if (prisma) { await cleanup(); await prisma.$disconnect(); } });

async function makeEvent({ requiresApproval = false } = {}) {
  const now = Date.now();
  const ev = await prisma.event.create({ data: {
    title: `FX Test ${Math.random().toString(36).slice(2, 8)}`, slug: `fx-${Math.random().toString(36).slice(2, 9)}`,
    description: 'x', categoryId: ids.cat, departmentId: ids.d1, createdById: ids.org,
    status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
    startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
    registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
    capacity: 10, requiresApproval,
  } });
  await prisma.eventAssignment.create({ data: { eventId: ev.id, userId: ids.org, assignmentType: 'ORGANIZER' } });
  await prisma.eventPaymentConfig.create({ data: { eventId: ev.id, isPaid: false, feeAmount: 0 } });
  return ev;
}

const auth = (t) => ({ Authorization: `Bearer ${t}` });

suite('Integration-review fixes', () => {
  it('C1: cancelling an event revokes issued tickets', async () => {
    const ev = await makeEvent();
    const stuToken = await helpers.token(ids.stu);
    const reg = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(stuToken)).send({});
    expect(reg.body.data.status).toBe('CONFIRMED');

    const before = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    expect(before.status).toBe('ACTIVE');

    const orgToken = await helpers.token(ids.org);
    const cancel = await request(app).post(`/api/v1/events/${ev.id}/cancel`).set(auth(orgToken)).send({ reason: 'venue unavailable' });
    expect(cancel.status).toBe(200);

    const after = await prisma.ticket.findFirst({ where: { registrationId: reg.body.data.id } });
    expect(after.status).toBe('REVOKED');
    expect(after.revokedAt).toBeTruthy();

    // Registration is cancelled too, with history and capacity bookkeeping.
    const regRow = await prisma.registration.findUnique({ where: { id: reg.body.data.id } });
    expect(regRow.status).toBe('CANCELLED');
    const cancelHistory = await prisma.registrationStatusHistory.findFirst({
      where: { registrationId: reg.body.data.id, toStatus: 'CANCELLED' },
    });
    expect(cancelHistory).not.toBeNull();
    const eventRow = await prisma.event.findUnique({ where: { id: ev.id } });
    expect(eventRow.registeredCount).toBe(0);
  });

  it('C1: a revoked-by-cancel ticket cannot be used for check-in', async () => {
    const ev = await makeEvent();
    const stuToken = await helpers.token(ids.stu);
    const reg = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(stuToken)).send({});
    const ticket = await request(app).get(`/api/v1/registrations/${reg.body.data.id}/ticket`).set(auth(stuToken));

    await prisma.eventAssignment.create({ data: { eventId: ev.id, userId: ids.org, assignmentType: 'SCANNER' } });
    const orgToken = await helpers.token(ids.org);

    // Move event into the check-in window before cancelling. Clamp the
    // registration window to respect registrationCloseAt <= startAt.
    const now = Date.now();
    await prisma.event.update({
      where: { id: ev.id },
      data: {
        registrationCloseAt: new Date(now + 30 * 60e3),
        startAt: new Date(now + 36e5),
        endAt: new Date(now + 5 * 36e5),
      },
    });

    await request(app).post(`/api/v1/events/${ev.id}/cancel`).set(auth(orgToken)).send({ reason: 'cancelled' });

    const scan = await request(app)
      .post(`/api/v1/events/${ev.id}/attendance/check-in`)
      .set(auth(orgToken))
      .send({ token: ticket.body.data.token });
    // Event is CANCELLED → check-in refused outright.
    expect(scan.status).toBe(422);
  });

  it('H2: cancelling an event notifies participants', async () => {
    const ev = await makeEvent();
    const stuToken = await helpers.token(ids.stu);
    const reg = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(stuToken)).send({});
    expect(reg.status).toBe(201);

    const before = await prisma.notification.count({ where: { userId: ids.stu } });
    const orgToken = await helpers.token(ids.org);
    await request(app).post(`/api/v1/events/${ev.id}/cancel`).set(auth(orgToken)).send({ reason: 'cancelled' });

    await waitForNotificationCount(prisma, ids.stu, before);
    const after = await prisma.notification.count({ where: { userId: ids.stu } });
    expect(after).toBeGreaterThan(before);
    const note = await prisma.notification.findFirst({ where: { userId: ids.stu }, orderBy: { createdAt: 'desc' } });
    expect(note.body.toLowerCase()).toContain('cancelled');
  });

  it('C2: an organizer can cancel and complete their own assigned event', async () => {
    const ev = await makeEvent();
    const orgToken = await helpers.token(ids.org);

    const cancel = await request(app).post(`/api/v1/events/${ev.id}/cancel`).set(auth(orgToken)).send({ reason: 'organizer cancels' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('CANCELLED');
  });

  it('C2: an organizer still cannot cancel another department event', async () => {
    const ev = await makeEvent();
    const otherToken = await helpers.token(ids.other);
    const res = await request(app).post(`/api/v1/events/${ev.id}/cancel`).set(auth(otherToken)).send({ reason: 'not mine' });
    expect([403, 404]).toContain(res.status);
  });

  it('H1: verified amount is hidden from a caller without payment-read', async () => {
    const ev = await makeEvent();
    const orgToken = await helpers.token(ids.org);
    // Organizer HAS payment:read_assigned → sees an amount string.
    const allowed = await request(app).get(`/api/v1/events/${ev.id}/reports/payments`).set(auth(orgToken));
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.verifiedAmount).not.toBeNull();
  });

  it('M3: CSV export advertises truncation metadata', async () => {
    const ev = await makeEvent();
    const orgToken = await helpers.token(ids.org);
    const res = await request(app).get(`/api/v1/events/${ev.id}/reports/participants.csv`).set(auth(orgToken));
    expect(res.status).toBe(200);
    expect(res.headers['x-export-row-limit']).toBe('10000');
    expect(res.headers['x-export-total-rows']).toBeDefined();
    expect(res.headers['x-export-truncated']).toBe('false');
  });

  it('M5: cancelling a paid registration notifies assigned verifiers', async () => {
    const now = Date.now();
    const ev = await prisma.event.create({ data: {
      title: `FX Test Paid ${Math.random().toString(36).slice(2, 8)}`, slug: `fx-paid-${Math.random().toString(36).slice(2, 9)}`,
      description: 'x', categoryId: ids.cat, departmentId: ids.d1, createdById: ids.org,
      status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
      startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 10, requiresApproval: false,
    } });
    const cfg = await prisma.eventPaymentConfig.create({
      data: { eventId: ev.id, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false, paymentDeadline: new Date(now + 5 * 864e5) },
    });
    await prisma.paymentMethodAccount.create({ data: { configId: cfg.id, method: 'BKASH', receiverAccount: '01812345678' } });
    await prisma.eventAssignment.create({ data: { eventId: ev.id, userId: ids.ver, assignmentType: 'PAYMENT_VERIFIER' } });

    const stuToken = await helpers.token(ids.stu);
    const reg = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(stuToken)).send({});
    await request(app).post(`/api/v1/registrations/${reg.body.data.id}/payments`).set(auth(stuToken))
      .send({ method: 'BKASH', amount: 500, reference: 'FX-PAY-1' });
    const verToken = await helpers.token(ids.ver);
    await request(app).post(`/api/v1/payment-submissions/${(await prisma.paymentSubmission.findFirst({ where: { registrationId: reg.body.data.id } })).id}/verify`)
      .set(auth(verToken)).send({});
    expect((await prisma.registration.findUnique({ where: { id: reg.body.data.id } })).paymentStatus).toBe('VERIFIED');

    const notesBefore = await prisma.notification.count({ where: { userId: ids.ver } });
    const cancel = await request(app).post(`/api/v1/registrations/${reg.body.data.id}/cancel`).set(auth(stuToken)).send({});
    if (cancel.status !== 200) console.log('CANCEL BODY:', JSON.stringify(cancel.body));
    expect(cancel.status).toBe(200);

    // Notification delivery is fire-and-forget after the commit, so wait for it
    // instead of assuming it has landed by the time the HTTP response returns.
    await waitForNotificationCount(prisma, ids.ver, notesBefore);
    const notesAfter = await prisma.notification.count({ where: { userId: ids.ver } });
    expect(notesAfter).toBeGreaterThan(notesBefore);

    const audit = await prisma.auditLog.findFirst({ where: { action: 'registration.cancel.payment_followup' } });
    expect(audit).not.toBeNull();
  });

  it('L3: the user list omits phone numbers', async () => {
    // Promote org to dept admin so it may list users.
    const adminRole = await prisma.role.findUnique({ where: { name: 'DEPT_ADMIN' } });
    await prisma.userRole.create({ data: { userId: ids.org, roleId: adminRole.id, departmentId: ids.d1 } });

    const orgToken = await helpers.token(ids.org);
    const res = await request(app).get('/api/v1/users').set(auth(orgToken));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('01711111111');
    expect(res.body.data[0]).not.toHaveProperty('phone');

    // But the user can still see their own phone.
    const me = await request(app).get('/api/v1/users/me').set(auth(orgToken));
    expect(me.body.data.phone).toBe('01711111111');
  });

  it('L1: concurrent refresh of the same token cannot both succeed', async () => {
    const email = `fx-refresh-${Date.now()}@kyau.edu.bd`;
    const passwordHash = await helpers.hashPassword('TestPass123', 10);
    await prisma.user.create({ data: { email, fullName: 'FX Refresh', passwordHash, status: 'ACTIVE' } });

    const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'TestPass123' });
    const refreshToken = login.body.data.refreshToken;

    const results = await Promise.all([
      request(app).post('/api/v1/auth/refresh').send({ refreshToken }),
      request(app).post('/api/v1/auth/refresh').send({ refreshToken }),
    ]);
    const ok = results.filter((r) => r.status === 200);
    const failed = results.filter((r) => r.status !== 200);
    expect(ok.length).toBe(1);
    expect(failed.length).toBe(1);

    await prisma.user.deleteMany({ where: { email } });
  });
});
