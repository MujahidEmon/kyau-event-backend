import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  organizer: 'at-organizer@kyau.edu.bd',
  scannerA: 'at-scannerA@kyau.edu.bd',
  scannerB: 'at-scannerB@kyau.edu.bd',
  deptAdmin: 'at-deptadmin@kyau.edu.bd',
  p1: 'at-p1@kyau.edu.bd',
  p2: 'at-p2@kyau.edu.bd',
  p3: 'at-p3@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'AT Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    // Corrections now outlive attendance rows (SetNull), so delete by eventId.
    await prisma.attendanceCorrection.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.attendanceCorrection.deleteMany({ where: { attendance: { eventId: { in: eventIds } } } });
    await prisma.attendanceRecord.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'AT Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'at-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['ATD1'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'at-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'AT Dept', code: 'ATD1' } });
  ids.d1 = d1.id;

  const mk = async (email, name) =>
    prisma.user.create({
      data: { email, fullName: name, phone: '01700000000', passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId: d1.id },
    });
  const org = await mk(EMAILS.organizer, 'AT Organizer');
  const sA = await mk(EMAILS.scannerA, 'AT Scanner A');
  const sB = await mk(EMAILS.scannerB, 'AT Scanner B');
  const da = await mk(EMAILS.deptAdmin, 'AT DeptAdmin');
  const p1 = await mk(EMAILS.p1, 'AT Participant One');
  const p2 = await mk(EMAILS.p2, 'AT Participant Two');
  const p3 = await mk(EMAILS.p3, 'AT Participant Three');
  Object.assign(ids, { organizer: org.id, scannerA: sA.id, scannerB: sB.id, deptAdmin: da.id, p1: p1.id, p2: p2.id, p3: p3.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  for (const u of [sA, sB, p1, p2, p3]) {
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

/** Published, in-window (starts in 1h, so within the 2h-before window), auto-approve, free. */
async function makeEvent({ startOffsetMs = 36e5 } = {}) {
  const now = Date.now();
  const event = await prisma.event.create({
    data: {
      title: `AT Test ${Math.random().toString(36).slice(2, 8)}`,
      slug: `at-test-${Math.random().toString(36).slice(2, 9)}`,
      description: 'attendance test',
      categoryId: ids.seminarId,
      departmentId: ids.d1,
      createdById: ids.organizer,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      venue: 'Hall',
      startAt: new Date(now + startOffsetMs),
      endAt: new Date(now + startOffsetMs + 4 * 36e5),
      registrationOpenAt: new Date(now - 3 * 864e5),
      // Must be <= startAt (DB constraint).
      registrationCloseAt: new Date(now + startOffsetMs - 60_000),
      capacity: 100,
      requiresApproval: false,
    },
  });
  await prisma.eventPaymentConfig.create({ data: { eventId: event.id, isPaid: false, feeAmount: 0 } });
  return event;
}

async function registerFor(userId, eventId) {
  const token = await helpers.token(userId);
  const res = await request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send({});
  return res.body.data;
}

async function getTicketToken(userId, registrationId) {
  const token = await helpers.token(userId);
  const res = await request(app).get(`/api/v1/registrations/${registrationId}/ticket`).set('Authorization', `Bearer ${token}`);
  return res.body.data.token;
}

async function assign(eventId, userId, assignmentType) {
  await prisma.eventAssignment.create({ data: { eventId, userId, assignmentType } });
}

async function scan(userId, eventId, token) {
  const t = await helpers.token(userId);
  return request(app).post(`/api/v1/events/${eventId}/attendance/check-in`).set('Authorization', `Bearer ${t}`).send({ token });
}

suite('Attendance integration (real DB)', () => {
  it('scanner checks a participant in with a valid token (minimal response)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    const res = await scan(ids.scannerA, event.id, token);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ registrationId: reg.id, method: 'QR', status: 'CHECKED_IN' });
    expect(res.body.data.participantName).toBeTruthy();

    // Minimal data only.
    const body = JSON.stringify(res.body).toLowerCase();
    expect(body).not.toContain(EMAILS.p1);
    expect(body).not.toContain('phone');
    expect(body).not.toContain('tokenhash');
    expect(body).not.toContain('payment');

    const record = await prisma.attendanceRecord.findUnique({ where: { registrationId: reg.id } });
    expect(record.method).toBe('QR');
    expect(record.checkedInById).toBe(ids.scannerA);

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: reg.id } });
    expect(ticket.status).toBe('USED');
    expect(ticket.usedAt).toBeTruthy();
    expect(ticket.usedById).toBe(ids.scannerA);
  });

  it('rejects an invalid token (404)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const res = await scan(ids.scannerA, event.id, 'x'.repeat(43));
    expect(res.status).toBe(404);
  });

  it('rejects a ticket belonging to another event (404, no leak)', async () => {
    const eventA = await makeEvent();
    const eventB = await makeEvent();
    await assign(eventA.id, ids.scannerA, 'SCANNER');
    await assign(eventB.id, ids.scannerA, 'SCANNER');

    const regB = await registerFor(ids.p1, eventB.id);
    const tokenB = await getTicketToken(ids.p1, regB.id);

    const res = await scan(ids.scannerA, eventA.id, tokenB);
    expect(res.status).toBe(404);
    // Nothing recorded.
    expect(await prisma.attendanceRecord.findUnique({ where: { registrationId: regB.id } })).toBeNull();
  });

  it('a scanner assigned to one event cannot scan for another (403)', async () => {
    const eventA = await makeEvent();
    const eventB = await makeEvent();
    await assign(eventA.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, eventB.id);
    const token = await getTicketToken(ids.p1, reg.id);

    const res = await scan(ids.scannerA, eventB.id, token);
    expect(res.status).toBe(403);
  });

  it('an unassigned user cannot scan (403)', async () => {
    const event = await makeEvent();
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);
    const res = await scan(ids.p3, event.id, token);
    expect(res.status).toBe(403);
  });

  it('rejects a revoked ticket (409)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    await prisma.ticket.updateMany({ where: { registrationId: reg.id }, data: { status: 'REVOKED', revokedAt: new Date() } });

    const res = await scan(ids.scannerA, event.id, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ticket_revoked');
  });

  it('rejects check-in for an unconfirmed registration (409)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    await prisma.registration.update({ where: { id: reg.id }, data: { status: 'PENDING' } });

    const res = await scan(ids.scannerA, event.id, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('registration_not_confirmed');
  });

  it('prevents a duplicate scan (409)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    const first = await scan(ids.scannerA, event.id, token);
    expect(first.status).toBe(200);

    const second = await scan(ids.scannerA, event.id, token);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('ticket_already_used');
  });

  it('never creates duplicate attendance under concurrent scans', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    await assign(event.id, ids.scannerB, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    // 6 concurrent scans by two different scanners.
    const scans = await Promise.all([
      scan(ids.scannerA, event.id, token),
      scan(ids.scannerB, event.id, token),
      scan(ids.scannerA, event.id, token),
      scan(ids.scannerB, event.id, token),
      scan(ids.scannerA, event.id, token),
      scan(ids.scannerB, event.id, token),
    ]);

    const ok = scans.filter((r) => r.status === 200);
    expect(ok.length).toBe(1);

    const records = await prisma.attendanceRecord.findMany({ where: { registrationId: reg.id } });
    expect(records.length).toBe(1);
  });

  it('manual check-in succeeds for an organizer and records the reason', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.organizer, 'ORGANIZER');
    const reg = await registerFor(ids.p2, event.id);
    const token = await helpers.token(ids.organizer);

    const res = await request(app)
      .post(`/api/v1/events/${event.id}/attendance/manual`)
      .set('Authorization', `Bearer ${token}`)
      .send({ registrationId: reg.id, reason: 'participant had no phone' });
    expect(res.status).toBe(201);
    expect(res.body.data.method).toBe('MANUAL');

    const audit = await prisma.auditLog.findFirst({ where: { action: 'attendance.manual_checkin', targetId: reg.id } });
    expect(audit).not.toBeNull();
  });

  it('manual check-in is denied for a plain volunteer assignment (D-26)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerB, 'VOLUNTEER');
    const reg = await registerFor(ids.p2, event.id);
    const token = await helpers.token(ids.scannerB);

    const res = await request(app)
      .post(`/api/v1/events/${event.id}/attendance/manual`)
      .set('Authorization', `Bearer ${token}`)
      .send({ registrationId: reg.id, reason: 'volunteer trying manual' });
    // Route-level permission denies a plain student volunteer (403).
    expect([403]).toContain(res.status);
  });

  it('manual check-in refuses an already-checked-in participant (409)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.organizer, 'ORGANIZER');
    const reg = await registerFor(ids.p2, event.id);
    const token = await helpers.token(ids.organizer);

    const body = { registrationId: reg.id, reason: 'no phone' };
    const first = await request(app).post(`/api/v1/events/${event.id}/attendance/manual`).set('Authorization', `Bearer ${token}`).send(body);
    expect(first.status).toBe(201);
    const second = await request(app).post(`/api/v1/events/${event.id}/attendance/manual`).set('Authorization', `Bearer ${token}`).send(body);
    expect(second.status).toBe(409);
  });

  it('rejects check-in outside the window (422)', async () => {
    // Event starts in 3 days → far outside the 2h-before window.
    const event = await makeEvent({ startOffsetMs: 3 * 864e5 });
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);

    const res = await scan(ids.scannerA, event.id, token);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('checkin_window_closed');
  });

  it('undo records a correction, removes attendance, and resets the ticket (D-31)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p3, event.id);
    const token = await getTicketToken(ids.p3, reg.id);
    await scan(ids.scannerA, event.id, token);

    const record = await prisma.attendanceRecord.findUnique({ where: { registrationId: reg.id } });
    const staffToken = await helpers.token(ids.scannerA);

    // The scanner has no attendance:correct; a dept admin does.
    const denied = await request(app)
      .post(`/api/v1/attendance/${record.id}/corrections`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ correctionType: 'UNDO', reason: 'wrong person scanned' });
    expect(denied.status).toBe(403);

    const adminToken = await helpers.token(ids.deptAdmin);
    // Dept admin needs event:update/assignment scope; assign them as organizer.
    await assign(event.id, ids.deptAdmin, 'ORGANIZER');
    const ok = await request(app)
      .post(`/api/v1/attendance/${record.id}/corrections`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ correctionType: 'UNDO', reason: 'wrong person scanned' });
    expect(ok.status).toBe(201);

    expect(await prisma.attendanceRecord.findUnique({ where: { id: record.id } })).toBeNull();
    // The correction survives the attendance row (attendanceId is SetNull);
    // query it by registrationId.
    const corrections = await prisma.attendanceCorrection.findMany({ where: { registrationId: reg.id } });
    expect(corrections.length).toBe(1);
    expect(corrections[0].correctionType).toBe('UNDO');
    expect(corrections[0].attendanceId).toBeNull();

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: reg.id } });
    expect(ticket.status).toBe('ACTIVE');
    expect(ticket.usedAt).toBeNull();

    // After undo the participant can be checked in again.
    const rescan = await scan(ids.scannerA, event.id, token);
    expect(rescan.status).toBe(200);
  });

  it('lists attendance for event staff and denies outsiders (404)', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p1, event.id);
    const token = await getTicketToken(ids.p1, reg.id);
    await scan(ids.scannerA, event.id, token);

    const staffToken = await helpers.token(ids.scannerA);
    const ok = await request(app).get(`/api/v1/events/${event.id}/attendance`).set('Authorization', `Bearer ${staffToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.length).toBe(1);
    expect(ok.body.meta).toMatchObject({ page: 1 });

    const outsiderToken = await helpers.token(ids.p3);
    const denied = await request(app).get(`/api/v1/events/${event.id}/attendance`).set('Authorization', `Bearer ${outsiderToken}`);
    expect([403, 404]).toContain(denied.status);
  });

  it('a participant can read their own attendance history', async () => {
    const event = await makeEvent();
    await assign(event.id, ids.scannerA, 'SCANNER');
    const reg = await registerFor(ids.p2, event.id);
    const token = await getTicketToken(ids.p2, reg.id);
    await scan(ids.scannerA, event.id, token);

    const userToken = await helpers.token(ids.p2);
    const res = await request(app).get('/api/v1/attendance/me').set('Authorization', `Bearer ${userToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].event.id).toBe(event.id);
  });
});
