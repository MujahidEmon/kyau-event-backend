import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'af-super@kyau.edu.bd',
  hod1: 'af-hod1@kyau.edu.bd',
  hod2: 'af-hod2@kyau.edu.bd',
  faculty: 'af-faculty@kyau.edu.bd',
  student: 'af-student@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({
    where: { title: { startsWith: 'AF Test' } },
    select: { id: true },
  });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: 'AFD1' } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'af-access-secret-0123456789';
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

  const dept = await prisma.department.create({ data: { name: 'AF Dept', code: 'AFD1' } });
  ids.dept = dept.id;

  const mk = async (email, fullName, departmentId = dept.id) =>
    prisma.user.create({
      data: {
        email,
        fullName,
        passwordHash: await hashPassword('TestPass123', 10),
        status: 'ACTIVE',
        departmentId,
      },
    });

  const superAdmin = await mk(EMAILS.superAdmin, 'AF Super', null);
  const hod1 = await mk(EMAILS.hod1, 'AF HOD One');
  const hod2 = await mk(EMAILS.hod2, 'AF HOD Two');
  const faculty = await mk(EMAILS.faculty, 'AF Faculty');
  const student = await mk(EMAILS.student, 'AF Student');
  Object.assign(ids, {
    superAdmin: superAdmin.id,
    hod1: hod1.id,
    hod2: hod2.id,
    faculty: faculty.id,
    student: student.id,
  });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: hod1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: dept.id } });
  await prisma.userRole.create({ data: { userId: hod2.id, roleId: await roleId('DEPT_ADMIN'), departmentId: dept.id } });
  await prisma.userRole.create({ data: { userId: faculty.id, roleId: await roleId('FACULTY'), departmentId: dept.id } });
  await prisma.userRole.create({ data: { userId: student.id, roleId: await roleId('STUDENT') } });

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const facultyToken = await helpers.token(faculty.id);
  const created = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${facultyToken}`)
    .send({
      title: 'AF Test Event',
      description: 'Audit fix test event',
      categoryId: ids.seminarId,
      departmentId: dept.id,
      startAt: new Date(now + 10 * 864e5).toISOString(),
      endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
      registrationOpenAt: new Date(now - 864e5).toISOString(),
      registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
      capacity: 100,
      requiresApproval: false,
      venue: 'Main Auditorium',
      visibility: 'PRIVATE',
    });
  ids.event = created.body.data.id;

  const tokens = {
    super: await helpers.token(superAdmin.id),
    hod1: await helpers.token(hod1.id),
    hod2: await helpers.token(hod2.id),
    faculty: facultyToken,
    student: await helpers.token(student.id),
  };
  ids.tokens = tokens;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

const auth = (token) => ({ Authorization: `Bearer ${token}` });

suite('Audit fixes (real DB)', () => {
  it('blocks a HOD from issuing a password reset for a peer HOD', async () => {
    const blocked = await request(app)
      .post(`/api/v1/users/${ids.hod2}/password-reset`)
      .set(auth(ids.tokens.hod1));
    expect(blocked.status).toBe(403);

    const allowed = await request(app)
      .post(`/api/v1/users/${ids.faculty}/password-reset`)
      .set(auth(ids.tokens.hod1));
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.token).toBeTruthy();
  });

  it('blocks a HOD from deactivating a peer HOD or themselves', async () => {
    const peer = await request(app)
      .patch(`/api/v1/users/${ids.hod2}/status`)
      .set(auth(ids.tokens.hod1))
      .send({ status: 'INACTIVE' });
    expect(peer.status).toBe(403);

    const self = await request(app)
      .patch(`/api/v1/users/${ids.hod1}/status`)
      .set(auth(ids.tokens.hod1))
      .send({ status: 'INACTIVE' });
    expect(self.status).toBe(403);
  });

  it('blocks assignment-type privilege escalation and approval-key custom roles', async () => {
    const selfAssign = await request(app)
      .post(`/api/v1/events/${ids.event}/assignments`)
      .set(auth(ids.tokens.hod1))
      .send({ userId: ids.hod1, assignmentType: 'PAYMENT_VERIFIER' });
    expect(selfAssign.status).toBe(403);
    expect(selfAssign.body.code).toBe('permission_escalation');

    const customRole = await request(app)
      .post(`/api/v1/events/${ids.event}/event-roles`)
      .set(auth(ids.tokens.hod1))
      .send({ name: 'Approver', permissions: ['event:hod_approve'] });
    expect(customRole.status).toBe(403);
  });

  it('allows a HOD to assign an operational role with grantable permissions', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.event}/assignments`)
      .set(auth(ids.tokens.hod1))
      .send({ userId: ids.student, assignmentType: 'ATTENDANCE_SCANNER' });
    expect(res.status).toBe(201);

    const lookup = await request(app)
      .get(`/api/v1/events/${ids.event}/attendance/lookup`)
      .set(auth(ids.tokens.student));
    expect(lookup.status).toBe(200);
    expect(Array.isArray(lookup.body.data)).toBe(true);
  });

  it('ticket email preview does not create a ticket or return a live token', async () => {
    const reg = await prisma.registration.create({
      data: {
        eventId: ids.event,
        userId: ids.student,
        status: 'CONFIRMED',
        paymentStatus: 'WAIVED',
        registeredAt: new Date(),
        confirmedAt: new Date(),
      },
    });
    const before = await prisma.ticket.count({ where: { registrationId: reg.id } });
    expect(before).toBe(0);

    const preview = await request(app)
      .get(`/api/v1/registrations/${reg.id}/ticket/email/preview`)
      .set(auth(ids.tokens.student));
    expect(preview.status).toBe(409);
    expect(preview.body.code).toBe('ticket_invalid');

    const after = await prisma.ticket.count({ where: { registrationId: reg.id } });
    expect(after).toBe(0);
  });

  it('rejects payment verification for a dead registration', async () => {
    await prisma.eventPaymentConfig.upsert({
      where: { eventId: ids.event },
      update: { isPaid: true, feeAmount: 100, proofRequired: false },
      create: {
        eventId: ids.event,
        isPaid: true,
        feeAmount: 100,
        currency: 'BDT',
        proofRequired: false,
      },
    });

    const assignment = await request(app)
      .post(`/api/v1/events/${ids.event}/assignments`)
      .set(auth(ids.tokens.super))
      .send({ userId: ids.faculty, assignmentType: 'PAYMENT_VERIFIER' });
    expect(assignment.status).toBe(201);

    const reg = await prisma.registration.create({
      data: {
        eventId: ids.event,
        userId: ids.hod2,
        status: 'REJECTED',
        paymentStatus: 'SUBMITTED',
        registeredAt: new Date(),
      },
    });
    const ref = `AFREF${Date.now()}`;
    const submission = await prisma.paymentSubmission.create({
      data: {
        registrationId: reg.id,
        method: 'BKASH',
        amount: 100,
        referenceRaw: ref,
        referenceNormalized: ref,
        status: 'SUBMITTED',
        submittedAt: new Date(),
      },
    });

    const verify = await request(app)
      .post(`/api/v1/payment-submissions/${submission.id}/verify`)
      .set(auth(ids.tokens.faculty));
    expect(verify.status).toBe(409);
    expect(verify.body.code).toBe('invalid_transition');
  });

  it('allows a committee manager to update a task', async () => {
    const committee = await request(app)
      .post(`/api/v1/events/${ids.event}/committees`)
      .set(auth(ids.tokens.faculty))
      .send({ type: 'ORGANIZING', name: 'AF Committee' });
    expect(committee.status).toBe(201);

    const task = await request(app)
      .post(`/api/v1/committees/${committee.body.data.id}/tasks`)
      .set(auth(ids.tokens.faculty))
      .send({ title: 'AF Task' });
    expect(task.status).toBe(201);

    const updated = await request(app)
      .patch(`/api/v1/tasks/${task.body.data.id}`)
      .set(auth(ids.tokens.faculty))
      .send({ status: 'IN_PROGRESS' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.status).toBe('IN_PROGRESS');
  });
});
