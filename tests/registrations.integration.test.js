import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  deptAdmin: 'rg-deptadmin@kyau.edu.bd',
  organizer: 'rg-organizer@kyau.edu.bd',
  s1: 'rg-student1@kyau.edu.bd',
  s2: 'rg-student2@kyau.edu.bd',
  s3: 'rg-student3@kyau.edu.bd',
  outsider: 'rg-outsider@kyau.edu.bd',
};

async function cleanup() {
  // Only touch rows this suite owns. (Deleting all registrations would break
  // other suites running in the same database.)
  const events = await prisma.event.findMany({
    where: { title: { startsWith: 'RG Test' } },
    select: { id: true },
  });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.registrationAnswer.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registrationFormField.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'RG Test' } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'rg-conc-' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'rg-otheradmin-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['RGD1', 'RGD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'rg-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'RG Dept One', code: 'RGD1' } });
  const d2 = await prisma.department.create({ data: { name: 'RG Dept Two', code: 'RGD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });

  const da = await mk(EMAILS.deptAdmin, 'RG DeptAdmin', d1.id);
  const org = await mk(EMAILS.organizer, 'RG Organizer', d1.id);
  const s1 = await mk(EMAILS.s1, 'RG Student 1', d1.id);
  const s2 = await mk(EMAILS.s2, 'RG Student 2', d1.id);
  const s3 = await mk(EMAILS.s3, 'RG Student 3', d1.id);
  const outsider = await mk(EMAILS.outsider, 'RG Outsider', d2.id);
  Object.assign(ids, { deptAdmin: da.id, organizer: org.id, s1: s1.id, s2: s2.id, s3: s3.id, outsider: outsider.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  for (const s of [s1, s2, s3, outsider]) {
    await prisma.userRole.create({ data: { userId: s.id, roleId: await roleId('STUDENT') } });
  }

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

async function makeEvent(overrides = {}) {
  const now = Date.now();
  return prisma.event.create({
    data: {
      title: `RG Test ${Math.random().toString(36).slice(2, 9)}`,
      slug: `rg-test-${Math.random().toString(36).slice(2, 9)}`,
      description: 'Registration test event',
      categoryId: ids.seminarId,
      departmentId: ids.d1,
      createdById: ids.organizer,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      audience: 'UNIVERSITY',
      venue: 'Hall',
      startAt: new Date(now + 10 * 864e5),
      endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5),
      registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 100,
      requiresApproval: true,
      ...overrides,
    },
  });
}

async function registerAs(userId, eventId, body = {}) {
  const token = await helpers.token(userId);
  return request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send(body);
}

suite('Registrations integration (real DB)', () => {
  it('registers the authenticated user as PENDING when approval is required', async () => {
    const event = await makeEvent({ requiresApproval: true });
    const res = await registerAs(ids.s1, event.id);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('PENDING');
    expect(res.body.data.paymentStatus).toBe('WAIVED');
    expect(res.body.data.userId).toBe(ids.s1);
  });

  it('derives the user from the token — a client userId is rejected', async () => {
    const event = await makeEvent();
    const token = await helpers.token(ids.s1);
    const res = await request(app)
      .post(`/api/v1/events/${event.id}/registrations`)
      .set('Authorization', `Bearer ${token}`)
      .send({ userId: ids.s2 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('auto-approves and confirms a free event when the event does not require approval', async () => {
    const event = await makeEvent({ requiresApproval: false });
    const res = await registerAs(ids.s2, event.id);
    expect(res.status).toBe(201);
    // auto-approved + WAIVED → confirmed by the cascade
    expect(res.body.data.status).toBe('CONFIRMED');
    expect(res.body.data.confirmedAt).toBeTruthy();

    const history = await prisma.registrationStatusHistory.findMany({ where: { registrationId: res.body.data.id }, orderBy: { createdAt: 'asc' } });
    expect(history.map((h) => h.toStatus)).toEqual(['APPROVED', 'CONFIRMED']);
  });

  it('prevents duplicate active registration (409)', async () => {
    const event = await makeEvent();
    const first = await registerAs(ids.s1, event.id);
    expect(first.status).toBe(201);
    const second = await registerAs(ids.s1, event.id);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('duplicate_registration');
  });

  it('allows re-registration after cancellation (partial unique index)', async () => {
    const event = await makeEvent();
    const first = await registerAs(ids.s3, event.id);
    expect(first.status).toBe(201);

    const token = await helpers.token(ids.s3);
    const cancel = await request(app)
      .post(`/api/v1/registrations/${first.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('CANCELLED');

    const second = await registerAs(ids.s3, event.id);
    expect(second.status).toBe(201);
  });

  it('rejects registration when the window is closed (422)', async () => {
    const event = await makeEvent({
      registrationOpenAt: new Date(Date.now() - 10 * 864e5),
      registrationCloseAt: new Date(Date.now() - 864e5),
    });
    const res = await registerAs(ids.s1, event.id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('registration_closed');
  });

  it('rejects registration for a non-published event (422)', async () => {
    const event = await makeEvent({ status: 'DRAFT' });
    const res = await registerAs(ids.s1, event.id);
    expect(res.status).toBe(422);
  });

  it('enforces department-audience eligibility (403)', async () => {
    const event = await makeEvent({ audience: 'DEPARTMENT' });
    const res = await registerAs(ids.outsider, event.id);
    expect(res.status).toBe(403);
  });

  it('hides a department-only event from other departments and anonymous discovery', async () => {
    const event = await makeEvent({ audience: 'DEPARTMENT' });

    const member = await helpers.token(ids.s1); // department 1
    const outsider = await helpers.token(ids.outsider); // department 2

    const memberDetail = await request(app).get(`/api/v1/events/${event.id}`).set('Authorization', `Bearer ${member}`);
    expect(memberDetail.status).toBe(200);

    const outsiderDetail = await request(app).get(`/api/v1/events/${event.id}`).set('Authorization', `Bearer ${outsider}`);
    expect(outsiderDetail.status).toBe(404);

    const anonymousDetail = await request(app).get(`/api/v1/events/${event.id}`);
    expect(anonymousDetail.status).toBe(404);

    const memberList = await request(app).get('/api/v1/events').query({ q: event.title }).set('Authorization', `Bearer ${member}`);
    expect(memberList.status).toBe(200);
    expect(memberList.body.data.some((row) => row.id === event.id)).toBe(true);

    const outsiderList = await request(app).get('/api/v1/events').query({ q: event.title }).set('Authorization', `Bearer ${outsider}`);
    expect(outsiderList.status).toBe(200);
    expect(outsiderList.body.data.some((row) => row.id === event.id)).toBe(false);

    const anonymousList = await request(app).get('/api/v1/events').query({ q: event.title });
    expect(anonymousList.status).toBe(200);
    expect(anonymousList.body.data.some((row) => row.id === event.id)).toBe(false);
  });

  it('enforces capacity (409) at the boundary', async () => {
    const event = await makeEvent({ capacity: 1 });
    const first = await registerAs(ids.s1, event.id);
    expect(first.status).toBe(201);
    const second = await registerAs(ids.s2, event.id);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('capacity_exceeded');

    const row = await prisma.event.findUnique({ where: { id: event.id } });
    expect(row.registeredCount).toBe(1);
  });

  it('never overbooks under concurrent registration', async () => {
    const event = await makeEvent({ capacity: 2 });
    // Fire 6 registrations concurrently for 6 distinct users.
    const extraUsers = [];
    for (let i = 0; i < 3; i += 1) {
      const u = await prisma.user.create({
        data: {
          email: `rg-conc-${i}-${Date.now()}@kyau.edu.bd`,
          fullName: `RG Conc ${i}`,
          passwordHash: (await import('../src/utils/password.js')).hashPassword
            ? await (await import('../src/utils/password.js')).hashPassword('TestPass123', 10)
            : 'x',
          status: 'ACTIVE',
          departmentId: ids.d1,
        },
      });
      extraUsers.push(u.id);
    }

    const users = [ids.s1, ids.s2, ids.s3, ...extraUsers];
    const results = await Promise.all(users.map((u) => registerAs(u, event.id)));
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);

    expect(created.length).toBe(2); // capacity
    expect(rejected.length).toBe(users.length - 2);

    const row = await prisma.event.findUnique({ where: { id: event.id } });
    expect(row.registeredCount).toBe(2);

    // No more than `capacity` active registrations exist.
    const activeCount = await prisma.registration.count({
      where: { eventId: event.id, status: { in: ['PENDING', 'APPROVED', 'CONFIRMED'] } },
    });
    expect(activeCount).toBeLessThanOrEqual(2);

    // FK-safe cleanup: registrations reference the users.
    await prisma.registration.deleteMany({ where: { eventId: event.id } });
    await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
  });

  it('validates custom form fields (required + option membership)', async () => {
    const event = await makeEvent();
    // Define fields as the organizer.
    const token = await helpers.token(ids.deptAdmin);
    const dept = await request(app)
      .post(`/api/v1/events/${event.id}/registration-form-fields`)
      .set('Authorization', `Bearer ${token}`)
      .send({ label: 'Department', fieldType: 'SELECT', isRequired: true, options: ['CSE', 'EEE'] });
    expect(dept.status).toBe(201);

    // Missing required answer → 422 invalid_form
    const missing = await registerAs(ids.s2, event.id, { answers: [] });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('invalid_form');

    // Invalid option → 422
    const badOption = await registerAs(ids.s2, event.id, {
      answers: [{ formFieldId: dept.body.data.id, value: 'BBA' }],
    });
    expect(badOption.status).toBe(422);

    // Valid → 201
    const ok = await registerAs(ids.s2, event.id, {
      answers: [{ formFieldId: dept.body.data.id, value: 'CSE' }],
    });
    expect(ok.status).toBe(201);
  });

  it('rejects an answer for an unknown form field (422)', async () => {
    const event = await makeEvent();
    const res = await registerAs(ids.s2, event.id, {
      answers: [{ formFieldId: '99999999-9999-4999-8999-999999999999', value: 'x' }],
    });
    expect(res.status).toBe(422);
  });

  it('staff approve with confirmation cascade; no confirm on unpaid paid-registration', async () => {
    const event = await makeEvent({ requiresApproval: true });
    // Add a paid payment config so paymentStatus is UNPAID (not WAIVED).
    await prisma.eventPaymentConfig.create({
      data: { eventId: event.id, isPaid: true, feeAmount: 500, currency: 'BDT' },
    });

    const reg = await registerAs(ids.s2, event.id);
    expect(reg.body.data.paymentStatus).toBe('UNPAID');

    const staffToken = await helpers.token(ids.deptAdmin);
    const approve = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/approve`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(approve.status).toBe(200);
    // Paid but unpaid → APPROVED, NOT CONFIRMED.
    expect(approve.body.data.status).toBe('APPROVED');
    expect(approve.body.data.confirmedAt).toBeNull();
  });

  it('free auto-approved registration confirms immediately (cascade)', async () => {
    const event = await makeEvent({ requiresApproval: false });
    const reg = await registerAs(ids.s2, event.id);
    expect(reg.body.data.status).toBe('CONFIRMED');
  });

  it('a plain student cannot review registrations (403: no capability)', async () => {
    const event = await makeEvent();
    const reg = await registerAs(ids.s1, event.id);
    const outsiderToken = await helpers.token(ids.outsider);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/approve`)
      .set('Authorization', `Bearer ${outsiderToken}`);
    expect(res.status).toBe(403);
  });

  it('a dept admin of another department cannot review (404: not in scope)', async () => {
    const event = await makeEvent();
    const reg = await registerAs(ids.s1, event.id);

    // Make a dept admin bound to department 2.
    const otherAdmin = await prisma.user.create({
      data: {
        email: `rg-otheradmin-${Date.now()}@kyau.edu.bd`,
        fullName: 'RG Other Admin',
        passwordHash: (await import('../src/utils/password.js')).hashPassword
          ? await (await import('../src/utils/password.js')).hashPassword('TestPass123', 10)
          : 'x',
        status: 'ACTIVE',
        departmentId: ids.d2,
      },
    });
    const deptAdminRole = await prisma.role.findUnique({ where: { name: 'DEPT_ADMIN' } });
    await prisma.userRole.create({
      data: { userId: otherAdmin.id, roleId: deptAdminRole.id, departmentId: ids.d2 },
    });

    const token = await helpers.token(otherAdmin.id);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/approve`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);

    await prisma.user.delete({ where: { id: otherAdmin.id } });
  });

  it('a student cannot read another student\'s registration (404)', async () => {
    const event = await makeEvent();
    const reg = await registerAs(ids.s1, event.id);
    const otherToken = await helpers.token(ids.s2);
    const res = await request(app).get(`/api/v1/registrations/${reg.body.data.id}`).set('Authorization', `Bearer ${otherToken}`);
    expect(res.status).toBe(404);
  });

  it('records status history and rejects illegal transitions', async () => {
    const event = await makeEvent();
    const reg = await registerAs(ids.s1, event.id);
    const staffToken = await helpers.token(ids.deptAdmin);

    const reject = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/reject`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Not eligible' });
    expect(reject.status).toBe(200);
    expect(reject.body.data.status).toBe('REJECTED');

    // approve after reject → illegal
    const illegal = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/approve`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(illegal.status).toBe(409);
    expect(illegal.body.code).toBe('invalid_transition');

    const token = await helpers.token(ids.s1);
    const history = await request(app)
      .get(`/api/v1/registrations/${reg.body.data.id}/status-history`)
      .set('Authorization', `Bearer ${token}`);
    expect(history.status).toBe(200);
    expect(history.body.data.map((h) => h.toStatus)).toEqual(['PENDING', 'REJECTED']);
  });

  it('staff can move a pending registration to the waiting list', async () => {
    const event = await makeEvent();
    const reg = await registerAs(ids.s1, event.id);

    const staffToken = await helpers.token(ids.deptAdmin);
    const res = await request(app)
      .post(`/api/v1/registrations/${reg.body.data.id}/waitlist`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('WAITLISTED');
  });

  it('listing event registrations is scoped (staff allowed, student denied)', async () => {
    const event = await makeEvent();
    await registerAs(ids.s1, event.id);
    await registerAs(ids.s2, event.id);

    const staffToken = await helpers.token(ids.deptAdmin);
    const ok = await request(app).get(`/api/v1/events/${event.id}/registrations`).set('Authorization', `Bearer ${staffToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.length).toBeGreaterThanOrEqual(2);
    expect(ok.body.meta).toMatchObject({ page: 1 });

    // A plain student has no staff read capability → 403.
    const studentToken = await helpers.token(ids.outsider);
    const denied = await request(app).get(`/api/v1/events/${event.id}/registrations`).set('Authorization', `Bearer ${studentToken}`);
    expect(denied.status).toBe(403);
  });

  it('GET /registrations/me returns only the caller\'s registrations', async () => {
    const event = await makeEvent();
    await registerAs(ids.s2, event.id);
    const token = await helpers.token(ids.s2);
    const res = await request(app).get('/api/v1/registrations/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.every((r) => r.userId === ids.s2)).toBe(true);
  });

  it('replays a completed registration for the same Idempotency-Key', async () => {
    const event = await makeEvent();
    const token = await helpers.token(ids.s1);
    const key = `rg-idem-${Date.now()}`;
    const send = (body) =>
      request(app)
        .post(`/api/v1/events/${event.id}/registrations`)
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', key)
        .send(body);

    const first = await send({});
    expect(first.status).toBe(201);
    const replay = await send({});
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(first.body.data.id);

    const conflict = await send({
      answers: [],
      documentMediaIds: ['11111111-1111-4111-8111-111111111111'],
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('idempotency_key_conflict');
  });

  it('a waitlisted participant can cancel without changing capacity', async () => {
    const event = await makeEvent({ capacity: 1, allowWaitlist: true, requiresApproval: false });
    await registerAs(ids.s1, event.id);
    const waiting = await registerAs(ids.s2, event.id);
    expect(waiting.body.data.status).toBe('WAITLISTED');

    const token = await helpers.token(ids.s2);
    const cancel = await request(app)
      .post(`/api/v1/registrations/${waiting.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('CANCELLED');

    const row = await prisma.event.findUnique({ where: { id: event.id } });
    expect(row.registeredCount).toBe(1);
  });

  it('enforces required checkbox and file-answer semantics', async () => {
    const event = await makeEvent({ requiresApproval: false });
    const staffToken = await helpers.token(ids.deptAdmin);
    const checkbox = await request(app)
      .post(`/api/v1/events/${event.id}/registration-form-fields`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ label: 'Accept rules', fieldType: 'CHECKBOX', isRequired: true });
    expect(checkbox.status).toBe(201);

    const refused = await registerAs(ids.s1, event.id, {
      answers: [{ formFieldId: checkbox.body.data.id, value: 'false' }],
    });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('invalid_form');
    expect(Array.isArray(refused.body.errors)).toBe(true);

    const accepted = await registerAs(ids.s1, event.id, {
      answers: [{ formFieldId: checkbox.body.data.id, value: 'true' }],
    });
    expect(accepted.status).toBe(201);
  });
});
