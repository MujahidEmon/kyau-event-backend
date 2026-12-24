import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'ap-super@kyau.edu.bd',
  hod1: 'ap-hod1@kyau.edu.bd',
  hod2: 'ap-hod2@kyau.edu.bd',
  faculty1: 'ap-faculty1@kyau.edu.bd',
  faculty2: 'ap-faculty2@kyau.edu.bd',
  student: 'ap-student@kyau.edu.bd',
};

async function cleanup() {
  await prisma.event.deleteMany({ where: { title: { startsWith: 'AP Test' } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: { in: ['APD1', 'APD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ap-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'AP Dept One', code: 'APD1' } });
  const d2 = await prisma.department.create({ data: { name: 'AP Dept Two', code: 'APD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, fullName, departmentId) =>
    prisma.user.create({
      data: {
        email,
        fullName,
        passwordHash: await hashPassword('TestPass123', 10),
        status: 'ACTIVE',
        departmentId,
      },
    });

  const superAdmin = await mk(EMAILS.superAdmin, 'AP Super', null);
  const hod1 = await mk(EMAILS.hod1, 'AP HOD One', d1.id);
  const hod2 = await mk(EMAILS.hod2, 'AP HOD Two', d2.id);
  const faculty1 = await mk(EMAILS.faculty1, 'AP Faculty One', d1.id);
  const faculty2 = await mk(EMAILS.faculty2, 'AP Faculty Two', d2.id);
  const student = await mk(EMAILS.student, 'AP Student', d1.id);
  Object.assign(ids, {
    superAdmin: superAdmin.id,
    hod1: hod1.id,
    hod2: hod2.id,
    faculty1: faculty1.id,
    faculty2: faculty2.id,
    student: student.id,
  });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: hod1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: hod2.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: faculty1.id, roleId: await roleId('FACULTY'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: faculty2.id, roleId: await roleId('FACULTY'), departmentId: d2.id } });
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
    title: `AP Test ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Approval workflow test',
    categoryId: ids.seminarId,
    departmentId: ids.d1,
    startAt: new Date(now + 10 * 864e5).toISOString(),
    endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
    registrationOpenAt: new Date(now - 864e5).toISOString(),
    registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
    capacity: 100,
    requiresApproval: false,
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

suite('Two-stage event approval (real DB)', () => {
  it('routes a faculty submission through HOD then Super Admin', async () => {
    const created = await createEventAs(ids.faculty1);
    const id = created.body.data.id;

    const submit = await act(ids.faculty1, id, 'submit');
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe('PENDING_HOD_APPROVAL');

    const hod = await act(ids.hod1, id, 'hod-approve', { note: 'looks good' });
    expect(hod.status).toBe(200);
    expect(hod.body.data.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');

    const final = await act(ids.superAdmin, id, 'approve', { note: 'approved' });
    expect(final.status).toBe(200);
    expect(final.body.data.status).toBe('PUBLISHED');
    expect(final.body.data.approvedById).toBe(ids.superAdmin);
    expect(final.body.data.publishedAt).toBeTruthy();

    const history = await prisma.eventStatusHistory.findMany({
      where: { eventId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((h) => h.toStatus)).toEqual([
      'DRAFT',
      'PENDING_HOD_APPROVAL',
      'PENDING_SUPER_ADMIN_APPROVAL',
      'PUBLISHED',
    ]);
    expect(history.find((h) => h.stage === 'HOD')?.reviewerAuthority).toBe('HOD');
  });

  it('sends an HOD-created event straight to Super Admin approval', async () => {
    const created = await createEventAs(ids.hod1);
    const id = created.body.data.id;
    const submit = await act(ids.hod1, id, 'submit');
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');
  });

  it('auto-approves and publishes a Super-Admin-created event on submit', async () => {
    const created = await createEventAs(ids.superAdmin);
    const id = created.body.data.id;
    const submit = await act(ids.superAdmin, id, 'submit');
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe('PUBLISHED');
    expect(submit.body.data.approvedById).toBe(ids.superAdmin);
    expect(submit.body.data.publishedAt).toBeTruthy();
  });

  it('rejects final approval out of sequence (409)', async () => {
    const created = await createEventAs(ids.faculty1);
    const id = created.body.data.id;
    await act(ids.faculty1, id, 'submit');
    const res = await act(ids.superAdmin, id, 'approve', {});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('invalid_transition');
  });

  it('a HOD from another department cannot run the HOD stage (404)', async () => {
    const created = await createEventAs(ids.faculty1);
    const id = created.body.data.id;
    await act(ids.faculty1, id, 'submit');
    const res = await act(ids.hod2, id, 'hod-approve', {});
    expect([403, 404]).toContain(res.status);
  });

  it('forbids Super Admin from bypassing the HOD approval stage (403)', async () => {
    const created = await createEventAs(ids.faculty1);
    const id = created.body.data.id;
    await act(ids.faculty1, id, 'submit');
    const res = await act(ids.superAdmin, id, 'hod-approve', {});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('hod_stage_forbidden');
  });

  it('forbids approving your own event, even as Super Admin', async () => {
    const created = await createEventAs(ids.superAdmin);
    const id = created.body.data.id;
    // Place the event in the final stage without going through submit's bypass.
    await prisma.event.update({ where: { id }, data: { status: 'PENDING_SUPER_ADMIN_APPROVAL' } });

    const res = await act(ids.superAdmin, id, 'approve', {});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('self_approval_forbidden');
  });

  it('re-opens approval when a critical field changes after approval', async () => {
    const created = await createEventAs(ids.faculty1);
    const id = created.body.data.id;
    await act(ids.faculty1, id, 'submit');
    await act(ids.hod1, id, 'hod-approve', {});
    await act(ids.superAdmin, id, 'approve', {});

    const facultyToken = await helpers.token(ids.faculty1);
    const edit = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({ title: `AP Test Reopened ${Math.random().toString(36).slice(2, 7)}` });

    expect(edit.status).toBe(200);
    expect(edit.body.data.status).toBe('PENDING_HOD_APPROVAL');
    expect(edit.body.data.approvedById).toBeNull();

    const reopened = await prisma.eventStatusHistory.findFirst({
      where: { eventId: id, decision: 'REAPPROVAL_REQUIRED' },
    });
    expect(reopened).toBeTruthy();
  });

  it('does not re-open approval for a Super-Admin-created event edit', async () => {
    const created = await createEventAs(ids.superAdmin);
    const id = created.body.data.id;
    await act(ids.superAdmin, id, 'submit');

    const token = await helpers.token(ids.superAdmin);
    const edit = await request(app)
      .patch(`/api/v1/events/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'super admin edit' });

    expect(edit.status).toBe(200);
    expect(edit.body.data.status).toBe('PUBLISHED');
  });
});
