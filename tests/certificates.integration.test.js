import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'ac-super@kyau.edu.bd',
  hod1: 'ac-hod1@kyau.edu.bd',
  faculty1: 'ac-faculty1@kyau.edu.bd',
  student1: 'ac-student1@kyau.edu.bd',
  student2: 'ac-student2@kyau.edu.bd',
  student3: 'ac-student3@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({
    where: { title: { startsWith: 'AC Test' } },
    select: { id: true },
  });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length > 0) {
    // Registrations use ON DELETE RESTRICT, so remove them first (their
    // certificates, tickets, attendance and payments cascade).
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: 'ACD1' } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ac-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'AC Dept One', code: 'ACD1' } });
  ids.d1 = d1.id;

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

  const superAdmin = await mk(EMAILS.superAdmin, 'AC Super', null);
  const hod1 = await mk(EMAILS.hod1, 'AC HOD', d1.id);
  const faculty1 = await mk(EMAILS.faculty1, 'AC Faculty', d1.id);
  const student1 = await mk(EMAILS.student1, 'AC Student One', d1.id);
  const student2 = await mk(EMAILS.student2, 'AC Student Two', d1.id);
  const student3 = await mk(EMAILS.student3, 'AC Student Three', d1.id);
  Object.assign(ids, {
    superAdmin: superAdmin.id,
    hod1: hod1.id,
    faculty1: faculty1.id,
    student1: student1.id,
    student2: student2.id,
    student3: student3.id,
  });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: hod1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: faculty1.id, roleId: await roleId('FACULTY'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: student1.id, roleId: await roleId('STUDENT') } });
  await prisma.userRole.create({ data: { userId: student2.id, roleId: await roleId('STUDENT') } });

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const facultyToken = await helpers.token(faculty1.id);
  const created = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${facultyToken}`)
    .send({
      title: `AC Test ${Math.random().toString(36).slice(2, 8)}`,
      description: 'Certificate test event',
      categoryId: ids.seminarId,
      departmentId: d1.id,
      startAt: new Date(now + 10 * 864e5).toISOString(),
      endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
      registrationOpenAt: new Date(now - 864e5).toISOString(),
      registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
      capacity: 100,
      requiresApproval: false,
      venue: 'Main Auditorium',
      visibility: 'PUBLIC',
    });
  ids.eventId = created.body.data.id;

  const act = async (userId, action, body) => {
    const token = await helpers.token(userId);
    const req = request(app)
      .post(`/api/v1/events/${ids.eventId}/${action}`)
      .set('Authorization', `Bearer ${token}`);
    return body ? req.send(body) : req;
  };

  await act(faculty1.id, 'submit');
  await act(hod1.id, 'hod-approve', {});
  await act(superAdmin.id, 'approve', {});

  // Enable certificates before any issuance.
  const hodToken = await helpers.token(hod1.id);
  await request(app)
    .put(`/api/v1/events/${ids.eventId}/certificate-config`)
    .set('Authorization', `Bearer ${hodToken}`)
    .send({ enabled: true, title: 'Certificate of Participation', minAttendancePercentage: 0 });

  // Three confirmed (free, no approval) registrations; only two check in.
  for (const [key, studentId] of [
    ['reg1', student1.id],
    ['reg2', student2.id],
    ['reg3', student3.id],
  ]) {
    const token = await helpers.token(studentId);
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/registrations`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    ids[key] = res.body.data.id;
  }

  for (const registrationId of [ids.reg1, ids.reg2]) {
    await prisma.attendanceRecord.create({
      data: {
        registrationId,
        eventId: ids.eventId,
        method: 'MANUAL',
        checkedInById: faculty1.id,
        checkedInAt: new Date(),
      },
    });
  }
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

async function tokenOf(userId) {
  return helpers.token(userId);
}

suite('Certificates (real DB)', () => {
  it('lists eligible participants', async () => {
    const token = await tokenOf(ids.hod1);
    const res = await request(app)
      .get(`/api/v1/events/${ids.eventId}/certificates/eligible`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.every((r) => r.alreadyIssued === false)).toBe(true);
    expect(res.body.data.map((r) => r.registrationId)).not.toContain(ids.reg3);
  });

  it('rejects certificate issuance to a participant without recorded attendance', async () => {
    const token = await tokenOf(ids.hod1);
    const res = await request(app)
      .post(`/api/v1/registrations/${ids.reg3}/certificate`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('not_eligible');
  });

  it('issues one certificate, then bulk-issues the remainder idempotently', async () => {
    const token = await tokenOf(ids.hod1);

    const single = await request(app)
      .post(`/api/v1/registrations/${ids.reg1}/certificate`)
      .set('Authorization', `Bearer ${token}`);
    expect(single.status).toBe(201);
    expect(single.body.data.certificateNumber).toMatch(/^KYAU-/);
    expect(single.body.data.verificationCode).toBeTruthy();
    ids.cert1 = single.body.data.id;
    ids.verifyCode = single.body.data.verificationCode;

    const bulk = await request(app)
      .post(`/api/v1/events/${ids.eventId}/certificates/bulk`)
      .set('Authorization', `Bearer ${token}`);
    expect(bulk.status).toBe(201);
    expect(bulk.body.data.totalEligible).toBe(2);
    expect(bulk.body.data.issued).toBe(1);
    expect(bulk.body.data.skipped).toBe(1);

    const bulkAgain = await request(app)
      .post(`/api/v1/events/${ids.eventId}/certificates/bulk`)
      .set('Authorization', `Bearer ${token}`);
    expect(bulkAgain.body.data.issued).toBe(0);
    expect(bulkAgain.body.data.skipped).toBe(2);
  });

  it('verifies a certificate publicly without exposing PII', async () => {
    const res = await request(app).get(`/api/v1/certificates/verify/${ids.verifyCode}`);
    expect(res.status).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.recipientName).toBe('AC Student One');
    expect(res.body.data).not.toHaveProperty('email');
    expect(res.body.data).not.toHaveProperty('userId');
  });

  it('downloads a branded PDF certificate', async () => {
    const token = await tokenOf(ids.student1);
    const res = await request(app)
      .get(`/api/v1/certificates/${ids.cert1}/download`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.slice(0, 4).toString()).toBe('%PDF');
  });

  it('revokes a certificate, after which public verification reports invalid', async () => {
    const token = await tokenOf(ids.hod1);
    const revoke = await request(app)
      .post(`/api/v1/certificates/${ids.cert1}/revoke`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Issued in error' });
    expect(revoke.status).toBe(200);
    expect(revoke.body.data.status).toBe('REVOKED');

    const verify = await request(app).get(`/api/v1/certificates/verify/${ids.verifyCode}`);
    expect(verify.status).toBe(200);
    expect(verify.body.data.valid).toBe(false);
    expect(verify.body.data.status).toBe('REVOKED');
  });

  it('denies certificate management to a participant', async () => {
    const token = await tokenOf(ids.student2);
    const eligible = await request(app)
      .get(`/api/v1/events/${ids.eventId}/certificates/eligible`)
      .set('Authorization', `Bearer ${token}`);
    expect([403, 404]).toContain(eligible.status);

    const bulk = await request(app)
      .post(`/api/v1/events/${ids.eventId}/certificates/bulk`)
      .set('Authorization', `Bearer ${token}`);
    expect([403, 404]).toContain(bulk.status);
  });
});
