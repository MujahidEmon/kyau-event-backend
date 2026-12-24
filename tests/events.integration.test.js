import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'ev-super@kyau.edu.bd',
  deptAdmin1: 'ev-deptadmin1@kyau.edu.bd',
  deptAdmin2: 'ev-deptadmin2@kyau.edu.bd',
  organizer1: 'ev-organizer1@kyau.edu.bd',
  student: 'ev-student@kyau.edu.bd',
};

async function cleanup() {
  await prisma.event.deleteMany({ where: { slug: { startsWith: 'ev-test-' } } });
  await prisma.event.deleteMany({ where: { title: { startsWith: 'EV Test' } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: { in: ['EVD1', 'EVD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ev-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'EV Dept One', code: 'EVD1' } });
  const d2 = await prisma.department.create({ data: { name: 'EV Dept Two', code: 'EVD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });

  const superAdmin = await mk(EMAILS.superAdmin, 'EV Super', null);
  const deptAdmin1 = await mk(EMAILS.deptAdmin1, 'EV DeptAdmin1', d1.id);
  const deptAdmin2 = await mk(EMAILS.deptAdmin2, 'EV DeptAdmin2', d2.id);
  const organizer1 = await mk(EMAILS.organizer1, 'EV Organizer1', d1.id);
  const student = await mk(EMAILS.student, 'EV Student', d1.id);
  Object.assign(ids, {
    superAdmin: superAdmin.id,
    deptAdmin1: deptAdmin1.id,
    deptAdmin2: deptAdmin2.id,
    organizer1: organizer1.id,
    student: student.id,
  });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: deptAdmin1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: deptAdmin2.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: organizer1.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: student.id, roleId: await roleId('STUDENT') } });

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

function eventBody(overrides = {}) {
  const now = Date.now();
  return {
    title: `EV Test ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Event integration test',
    categoryId: ids.seminarId,
    departmentId: ids.d1,
    startAt: new Date(now + 10 * 864e5).toISOString(),
    endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
    registrationOpenAt: new Date(now - 864e5).toISOString(),
    registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
    capacity: 100,
    requiresApproval: true,
    venue: 'Main Auditorium',
    visibility: 'PUBLIC',
    ...overrides,
  };
}

async function createEventAs(userId, overrides) {
  const token = await helpers.token(userId);
  return request(app).post('/api/v1/events').set('Authorization', `Bearer ${token}`).send(eventBody(overrides));
}

async function act(userId, id, action, body) {
  const token = await helpers.token(userId);
  const req = request(app).post(`/api/v1/events/${id}/${action}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
}

suite('Events integration (real DB)', () => {
  it('creates a draft event with status history', async () => {
    const res = await createEventAs(ids.organizer1);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('DRAFT');

    const history = await prisma.eventStatusHistory.findMany({ where: { eventId: res.body.data.id } });
    expect(history).toHaveLength(1);
    expect(history[0].toStatus).toBe('DRAFT');
    expect(history[0].fromStatus).toBeNull();
  });

  it('validates date/deadline integrity (400)', async () => {
    const token = await helpers.token(ids.organizer1);
    const body = eventBody({ registrationCloseAt: new Date(Date.now() + 20 * 864e5).toISOString() });
    const res = await request(app).post('/api/v1/events').set('Authorization', `Bearer ${token}`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('organizer cannot create an event in another department (403)', async () => {
    const res = await createEventAs(ids.organizer1, { departmentId: ids.d2 });
    expect(res.status).toBe(403);
  });

  it('student cannot create events (403)', async () => {
    const res = await createEventAs(ids.student);
    expect(res.status).toBe(403);
  });

  it('rejects a banned category id', async () => {
    const token = await helpers.token(ids.organizer1);
    const res = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${token}`)
      .send(eventBody({ categoryId: '99999999-9999-4999-8999-999999999999' }));
    expect(res.status).toBe(404);
  });

  it('full lifecycle as dept admin: draft → submit → approve & publish(super) → complete → archive', async () => {
    const created = await createEventAs(ids.organizer1);
    const id = created.body.data.id;

    // submit (organizer via assignment-less department grant? Organizer role
    // only has create/update; submit comes from an assignment, so use dept admin)
    const submit = await act(ids.deptAdmin1, id, 'submit');
    expect(submit.status).toBe(200);
    // The creator is a FACULTY/ORGANIZER, so the HOD stage comes first.
    expect(submit.body.data.status).toBe('PENDING_HOD_APPROVAL');

    // Final approval is still Super-Admin-only; the HOD cannot skip their stage.
    const deniedApprove = await act(ids.deptAdmin1, id, 'approve', {});
    expect(deniedApprove.status).toBe(403);

    // HOD first-stage approval.
    const hodApprove = await act(ids.deptAdmin1, id, 'hod-approve', { note: 'ok' });
    expect(hodApprove.status).toBe(200);
    expect(hodApprove.body.data.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');

    // Super Admin final approval publishes immediately.
    const approve = await act(ids.superAdmin, id, 'approve', { note: 'ok' });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe('PUBLISHED');
    expect(approve.body.data.approvedById).toBe(ids.superAdmin);
    expect(approve.body.data.publishedAt).toBeTruthy();

    // No separate publish step is required (or allowed) after approval.
    const publishAfter = await act(ids.deptAdmin1, id, 'publish');
    expect(publishAfter.status).toBe(409);
    expect(publishAfter.body.code).toBe('invalid_transition');

    // complete before end time is rejected
    const earlyComplete = await act(ids.deptAdmin1, id, 'complete');
    expect(earlyComplete.status).toBe(422);
    expect(earlyComplete.body.code).toBe('event_not_ended');

    // history recorded every transition
    const history = await prisma.eventStatusHistory.findMany({ where: { eventId: id }, orderBy: { createdAt: 'asc' } });
    expect(history.map((h) => h.toStatus)).toEqual([
      'DRAFT',
      'PENDING_HOD_APPROVAL',
      'PENDING_SUPER_ADMIN_APPROVAL',
      'PUBLISHED',
    ]);
  });

  it('rejects illegal transition: publish directly from DRAFT (409)', async () => {
    const created = await createEventAs(ids.organizer1);
    const res = await act(ids.deptAdmin1, created.body.data.id, 'publish');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('invalid_transition');
  });

  it('rejects approval of a non-submitted event (409)', async () => {
    const created = await createEventAs(ids.organizer1);
    const res = await act(ids.superAdmin, created.body.data.id, 'approve', {});
    expect(res.status).toBe(409);
  });

  it('HOD rejects a submitted faculty event, then it can be edited and resubmitted', async () => {
    const created = await createEventAs(ids.organizer1);
    const id = created.body.data.id;
    await act(ids.deptAdmin1, id, 'submit');

    const rejected = await act(ids.deptAdmin1, id, 'hod-reject', { reason: 'Missing speaker details' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe('REJECTED');

    // editable while REJECTED
    const token = await helpers.token(ids.deptAdmin1);
    const edit = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'Updated description after rejection' });
    expect(edit.status).toBe(200);

    const resubmit = await act(ids.deptAdmin1, id, 'submit');
    expect(resubmit.status).toBe(200);
    expect(resubmit.body.data.status).toBe('PENDING_HOD_APPROVAL');
  });

  it('dept admin cannot manage events in another department (404)', async () => {
    const created = await createEventAs(ids.deptAdmin2, { departmentId: ids.d2 });
    expect(created.status).toBe(201);
    const res = await act(ids.deptAdmin1, created.body.data.id, 'submit');
    expect(res.status).toBe(404);
  });

  it('management listing is scoped to the caller department', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app).get('/api/v1/events/manage/list').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const depts = new Set(res.body.data.map((e) => e.departmentId));
    expect(depts.has(ids.d2)).toBe(false);
  });

  it('public discovery only returns published + public events', async () => {
    const draft = await createEventAs(ids.deptAdmin1, { visibility: 'PUBLIC' });
    const res = await request(app).get('/api/v1/events?limit=100');
    expect(res.status).toBe(200);
    expect(res.body.data.every((e) => e.status === 'PUBLISHED' && e.visibility === 'PUBLIC')).toBe(true);
    expect(res.body.data.some((e) => e.id === draft.body.data.id)).toBe(false);
  });

  it('public can read a published public event without auth', async () => {
    const created = await createEventAs(ids.deptAdmin1);
    const id = created.body.data.id;
    await act(ids.deptAdmin1, id, 'submit');
    await act(ids.superAdmin, id, 'approve', {});

    const res = await request(app).get(`/api/v1/events/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBeTruthy();
  });

  it('a DRAFT event is not readable by an unrelated authenticated user (404)', async () => {
    const created = await createEventAs(ids.deptAdmin2, { departmentId: ids.d2 });
    expect(created.status).toBe(201);
    const token = await helpers.token(ids.student);
    const res = await request(app).get(`/api/v1/events/${created.body.data.id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('cancel requires a reason and moves to CANCELLED', async () => {
    const created = await createEventAs(ids.deptAdmin1);
    const id = created.body.data.id;
    const noReason = await act(ids.deptAdmin1, id, 'cancel', {});
    expect(noReason.status).toBe(400);
    const cancelled = await act(ids.deptAdmin1, id, 'cancel', { reason: 'Venue unavailable' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('CANCELLED');

    // archive from CANCELLED is allowed
    const archived = await act(ids.deptAdmin1, id, 'archive');
    expect(archived.status).toBe(200);
    expect(archived.body.data.status).toBe('ARCHIVED');

    // terminal: no further transitions
    const again = await act(ids.deptAdmin1, id, 'submit');
    expect(again.status).toBe(409);
  });

  it('registration window can be changed only while PUBLISHED and must stay valid', async () => {
    const created = await createEventAs(ids.deptAdmin1);
    const id = created.body.data.id;
    const token = await helpers.token(ids.deptAdmin1);

    // not published yet → 409
    const early = await request(app)
      .patch(`/api/v1/events/${id}/registration-window`)
      .set('Authorization', `Bearer ${token}`)
      .send({ registrationCloseAt: new Date(Date.now() + 864e5).toISOString() });
    expect(early.status).toBe(409);

    await act(ids.deptAdmin1, id, 'submit');
    await act(ids.superAdmin, id, 'approve', {});

    const ok = await request(app)
      .patch(`/api/v1/events/${id}/registration-window`)
      .set('Authorization', `Bearer ${token}`)
      .send({ registrationOpenAt: new Date(Date.now() - 864e5).toISOString(), registrationCloseAt: new Date(Date.now() + 864e5).toISOString() });
    expect(ok.status).toBe(200);
  });

  it('status history is readable by an authorized manager and paginated', async () => {
    const created = await createEventAs(ids.deptAdmin1);
    const id = created.body.data.id;
    await act(ids.deptAdmin1, id, 'submit');
    await act(ids.superAdmin, id, 'approve', {});

    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .get(`/api/v1/events/${id}/status-history`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(3);
    expect(res.body.meta).toMatchObject({ page: 1 });
  });

  it('rejects an inactive category on create', async () => {
    const cat = await prisma.eventCategory.findUnique({ where: { slug: 'workshop' } });
    await prisma.eventCategory.update({ where: { id: cat.id }, data: { isActive: false } });
    try {
      const res = await createEventAs(ids.organizer1, { categoryId: cat.id });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('category_inactive');
    } finally {
      await prisma.eventCategory.update({ where: { id: cat.id }, data: { isActive: true } });
    }
  });

  it('locks event dates, but not capacity or the deadline, once registrations exist', async () => {
    const created = await createEventAs(ids.deptAdmin1);
    const id = created.body.data.id;
    // Simulate an existing registration by bumping the counter.
    await prisma.event.update({ where: { id }, data: { registeredCount: 3 } });

    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startAt: new Date(Date.now() + 40 * 864e5).toISOString(), endAt: new Date(Date.now() + 41 * 864e5).toISOString() });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('event_locked_after_registrations');

    const raise = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ capacity: 500 });
    expect(raise.status).toBe(200);
    expect(raise.body.data.capacity).toBe(500);

    const tooLow = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ capacity: 2 });
    expect(tooLow.status).toBe(422);
    expect(tooLow.body.code).toBe('capacity_below_registrations');
  });

  it('lists the six approved categories publicly and rejects a banned create', async () => {
    const list = await request(app).get('/api/v1/event-categories?limit=100');
    expect(list.status).toBe(200);
    const slugs = list.body.data.map((c) => c.slug);
    expect(slugs).toEqual(
      expect.arrayContaining(['seminar', 'workshop', 'conference', 'training-session', 'department-tour', 'cultural-program']),
    );

    const token = await helpers.token(ids.superAdmin);
    const bad = await request(app)
      .post('/api/v1/event-categories')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Hackathon' });
    expect(bad.status).toBe(400);
  });
});
