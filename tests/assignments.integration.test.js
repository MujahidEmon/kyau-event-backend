import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'as-super@kyau.edu.bd',
  hod1: 'as-hod1@kyau.edu.bd',
  hod2: 'as-hod2@kyau.edu.bd',
  faculty1: 'as-faculty1@kyau.edu.bd',
  faculty2: 'as-faculty2@kyau.edu.bd',
  student1: 'as-student1@kyau.edu.bd',
  student2: 'as-student2@kyau.edu.bd',
  inactive: 'as-inactive@kyau.edu.bd',
};

async function cleanup() {
  await prisma.event.deleteMany({ where: { title: { startsWith: 'AS Test' } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: { in: ['ASD1', 'ASD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'as-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');

  prisma = getPrisma();
  app = createApp();
  helpers = {
    token: async (userId) => {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
      return signAccessToken({ userId, tokenVersion: user.tokenVersion });
    },
  };

  await cleanup();

  const d1 = await prisma.department.create({ data: { name: 'AS Dept One', code: 'ASD1' } });
  const d2 = await prisma.department.create({ data: { name: 'AS Dept Two', code: 'ASD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, fullName, departmentId, status = 'ACTIVE') =>
    prisma.user.create({
      data: { email, fullName, passwordHash: await hashPassword('TestPass123', 10), status, departmentId },
    });

  const superAdmin = await mk(EMAILS.superAdmin, 'AS Super', null);
  const hod1 = await mk(EMAILS.hod1, 'AS HOD One', d1.id);
  const hod2 = await mk(EMAILS.hod2, 'AS HOD Two', d2.id);
  const faculty1 = await mk(EMAILS.faculty1, 'AS Faculty One', d1.id);
  const faculty2 = await mk(EMAILS.faculty2, 'AS Faculty Two', d2.id);
  const student1 = await mk(EMAILS.student1, 'AS Student One', d1.id);
  const student2 = await mk(EMAILS.student2, 'AS Student Two', d1.id);
  const inactive = await mk(EMAILS.inactive, 'AS Inactive', d1.id, 'INACTIVE');
  Object.assign(ids, {
    superAdmin: superAdmin.id,
    hod1: hod1.id,
    hod2: hod2.id,
    faculty1: faculty1.id,
    faculty2: faculty2.id,
    student1: student1.id,
    student2: student2.id,
    inactive: inactive.id,
  });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: hod1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: hod2.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: faculty1.id, roleId: await roleId('FACULTY'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: faculty2.id, roleId: await roleId('FACULTY'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: student1.id, roleId: await roleId('STUDENT') } });
  await prisma.userRole.create({ data: { userId: student2.id, roleId: await roleId('STUDENT') } });

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const eventBody = (departmentId) => ({
    title: `AS Test ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Assignment test event',
    categoryId: ids.seminarId,
    departmentId,
    startAt: new Date(now + 10 * 864e5).toISOString(),
    endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
    registrationOpenAt: new Date(now - 864e5).toISOString(),
    registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
    capacity: 100,
    requiresApproval: false,
    venue: 'Main Auditorium',
    visibility: 'PUBLIC',
  });

  const token1 = await helpers.token(faculty1.id);
  const evA = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${token1}`)
    .send(eventBody(d1.id));
  ids.eventA = evA.body.data.id;

  const token2 = await helpers.token(faculty2.id);
  const evB = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${token2}`)
    .send(eventBody(d2.id));
  ids.eventB = evB.body.data.id;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

async function post(userId, path, body) {
  const token = await helpers.token(userId);
  return request(app).post(path).set('Authorization', `Bearer ${token}`).send(body);
}
async function get(userId, path) {
  const token = await helpers.token(userId);
  return request(app).get(path).set('Authorization', `Bearer ${token}`);
}
async function del(userId, path) {
  const token = await helpers.token(userId);
  return request(app).delete(path).set('Authorization', `Bearer ${token}`);
}
async function patch(userId, path, body) {
  const token = await helpers.token(userId);
  return request(app).patch(path).set('Authorization', `Bearer ${token}`).send(body);
}

suite('Event team assignments (real DB)', () => {
  it('assigns an event role and grants its scoped permissions', async () => {
    const res = await post(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.student1,
      assignmentType: 'ATTENDANCE_SCANNER',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.assignmentType).toBe('ATTENDANCE_SCANNER');
    expect(res.body.data.effectivePermissions).toContain('attendance:checkin');

    const list = await get(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`);
    expect(list.status).toBe(200);
    expect(list.body.data.some((a) => a.userId === ids.student1)).toBe(true);
  });

  it('rejects a duplicate assignment (409)', async () => {
    const res = await post(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.student1,
      assignmentType: 'ATTENDANCE_SCANNER',
    });
    expect(res.status).toBe(409);
  });

  it('rejects assigning an inactive account (409)', async () => {
    const res = await post(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.inactive,
      assignmentType: 'EVENT_STAFF',
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('user_inactive');
  });

  it('prevents a HOD from another department assigning staff (403/404)', async () => {
    const res = await post(ids.hod2, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.student2,
      assignmentType: 'EVENT_STAFF',
    });
    expect([403, 404]).toContain(res.status);
  });

  it('blocks permission escalation by a non-super-admin (403)', async () => {
    const res = await post(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.student2,
      assignmentType: 'EVENT_STAFF',
      permissions: ['payment:verify'],
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('permission_escalation');
  });

  it('creates and assigns a custom event role', async () => {
    const role = await post(ids.hod1, `/api/v1/events/${ids.eventA}/event-roles`, {
      name: 'Registration Desk',
      permissions: ['registration:read_assigned', 'registration:approve'],
    });
    expect(role.status).toBe(201);
    const roleId = role.body.data.id;

    const assignment = await post(ids.hod1, `/api/v1/events/${ids.eventA}/assignments`, {
      userId: ids.student2,
      customRoleId: roleId,
    });
    expect(assignment.status).toBe(201);
    expect(assignment.body.data.customRoleId).toBe(roleId);
    expect(assignment.body.data.effectivePermissions).toContain('registration:approve');

    // Deleting a role that is still assigned is blocked.
    const blocked = await del(ids.hod1, `/api/v1/events/${ids.eventA}/event-roles/${roleId}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('role_in_use');

    ids.customRoleId = roleId;
    ids.customAssignmentId = assignment.body.data.id;
  });

  it('updates an assignment and records history', async () => {
    const res = await patch(
      ids.hod1,
      `/api/v1/events/${ids.eventA}/assignments/${ids.customAssignmentId}`,
      { assignmentType: 'EVENT_STAFF' },
    );
    expect(res.status).toBe(200);
    expect(res.body.data.assignmentType).toBe('EVENT_STAFF');

    const history = await get(ids.hod1, `/api/v1/events/${ids.eventA}/assignments/history`);
    expect(history.status).toBe(200);
    expect(history.body.data.some((h) => h.action === 'UPDATED')).toBe(true);
  });

  it('revokes an assignment and records history', async () => {
    const res = await del(
      ids.hod1,
      `/api/v1/events/${ids.eventA}/assignments/${ids.customAssignmentId}`,
    );
    expect(res.status).toBe(204);

    const history = await get(ids.hod1, `/api/v1/events/${ids.eventA}/assignments/history`);
    expect(history.body.data.some((h) => h.action === 'REVOKED')).toBe(true);
  });

  it('searches assignable users by role, department and text', async () => {
    const res = await get(
      ids.hod1,
      `/api/v1/events/${ids.eventA}/assignable-users?role=FACULTY&departmentId=${ids.d1}&q=AS%20Faculty`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.some((u) => u.id === ids.faculty1)).toBe(true);
    expect(res.body.data.every((u) => u.department?.id === ids.d1)).toBe(true);
  });

  it('does not expose staff endpoints to a participant', async () => {
    const res = await get(ids.student1, `/api/v1/events/${ids.eventA}/assignments`);
    expect([403, 404]).toContain(res.status);
  });

  it('allows removing an assignment after the event reaches a terminal status', async () => {
    const created = await post(ids.hod2, `/api/v1/events/${ids.eventB}/assignments`, {
      userId: ids.student2,
      assignmentType: 'EVENT_STAFF',
    });
    expect(created.status).toBe(201);

    await prisma.event.update({
      where: { id: ids.eventB },
      data: { status: 'COMPLETED' },
    });

    const removed = await del(
      ids.hod2,
      `/api/v1/events/${ids.eventB}/assignments/${created.body.data.id}`,
    );
    expect(removed.status).toBe(204);
  });
});
