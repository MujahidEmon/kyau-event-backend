import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  organizer: 'rp-organizer@kyau.edu.bd',
  otherOrg: 'rp-otherorg@kyau.edu.bd',
  student: 'rp-student@kyau.edu.bd',
  formula: 'rp-formula@kyau.edu.bd',
  second: 'rp-second@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'RP Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.attendanceCorrection.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.attendanceRecord.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.committeeTask.deleteMany({ where: { committee: { eventId: { in: eventIds } } } });
    await prisma.committeeMember.deleteMany({ where: { committee: { eventId: { in: eventIds } } } });
    await prisma.committee.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eventIds } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: 'rp-' } } } });
  await prisma.auditLog.deleteMany({ where: { action: 'report.export' } });
  await prisma.event.deleteMany({ where: { title: { startsWith: 'RP Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'rp-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['RPD1', 'RPD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'rp-access-secret-0123456789';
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
    hashPassword,
  };

  await cleanup();

  const d1 = await prisma.department.create({ data: { name: 'RP Dept One', code: 'RPD1' } });
  const d2 = await prisma.department.create({ data: { name: 'RP Dept Two', code: 'RPD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });
  const org = await mk(EMAILS.organizer, 'RP Organizer', d1.id);
  const other = await mk(EMAILS.otherOrg, 'RP Other Org', d2.id);
  const stu = await mk(EMAILS.student, 'RP Student', d1.id);
  // A name crafted to attempt CSV formula injection.
  const formula = await mk(EMAILS.formula, '=HYPERLINK("http://evil","x")', d1.id);
  const second = await mk(EMAILS.second, 'RP Second', d1.id);
  Object.assign(ids, { organizer: org.id, otherOrg: other.id, student: stu.id, formula: formula.id, second: second.id });

  // Give the formula-user a studentId that also looks like a formula.
  await prisma.user.update({ where: { id: formula.id }, data: { studentId: '=1+1' } });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: other.id, roleId: await roleId('ORGANIZER'), departmentId: d2.id } });
  for (const u of [stu, formula, second]) {
    await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });
  }

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const mkEvent = (title, departmentId) =>
    prisma.event.create({
      data: {
        title,
        slug: `${title.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`,
        description: 'reports test',
        categoryId: ids.seminarId,
        departmentId,
        createdById: org.id,
        status: 'PUBLISHED',
        visibility: 'PUBLIC',
        venue: 'Hall',
        startAt: new Date(now + 10 * 864e5),
        endAt: new Date(now + 10 * 864e5 + 36e5),
        registrationOpenAt: new Date(now - 864e5),
        registrationCloseAt: new Date(now + 8 * 864e5),
        capacity: 50,
        requiresApproval: false,
      },
    });

  const event = await mkEvent('RP Test Event', d1.id);
  const otherEvent = await mkEvent('RP Test Other', d2.id);
  ids.event = event.id;
  ids.otherEvent = otherEvent.id;

  await prisma.eventAssignment.create({ data: { eventId: event.id, userId: org.id, assignmentType: 'ORGANIZER' } });
  await prisma.eventPaymentConfig.create({ data: { eventId: event.id, isPaid: false, feeAmount: 0 } });

  // Seed registrations with varied statuses.
  const seedReg = async (userId, status) =>
    prisma.registration.create({
      data: { eventId: event.id, userId, status, paymentStatus: status === 'CONFIRMED' ? 'WAIVED' : 'UNPAID', registeredAt: new Date() },
    });
  await seedReg(ids.student, 'CONFIRMED');
  await seedReg(ids.formula, 'CONFIRMED');
  await seedReg(ids.second, 'PENDING');

  // Attendance for one confirmed participant.
  await prisma.attendanceRecord.create({
    data: { registrationId: (await prisma.registration.findFirst({ where: { eventId: event.id, userId: ids.student } })).id, eventId: event.id, method: 'QR', checkedInById: org.id, checkedInAt: new Date() },
  });

  // A committee + tasks.
  const committee = await prisma.committee.create({ data: { eventId: event.id, type: 'ORGANIZING' } });
  await prisma.committeeTask.create({ data: { committeeId: committee.id, title: 'Task A', status: 'DONE' } });
  await prisma.committeeTask.create({ data: { committeeId: committee.id, title: 'Task B', status: 'TODO' } });
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

const auth = (t) => ({ Authorization: `Bearer ${t}` });

suite('Reports integration (real DB)', () => {
  it('organizer reads registration counts by status', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/registrations`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.byStatus.CONFIRMED).toBe(2);
    expect(res.body.data.byStatus.PENDING).toBe(1);
    expect(res.body.data.total).toBe(3);
    expect(res.body.data.capacity).toBe(50);
  });

  it('participant list is paginated and contains only approved fields', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .get(`/api/v1/events/${ids.event}/reports/participants?page=1&limit=2`)
      .set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });

    const row = res.body.data[0];
    expect(Object.keys(row).sort()).toEqual(
      ['paymentStatus', 'registeredAt', 'status', 'studentId', 'studentName'].sort(),
    );
    // No sensitive fields leak.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('passwordHash');
    expect(body).not.toContain('referenceNormalized');
    expect(body).not.toContain('phone');
    expect(body).not.toContain('email');
  });

  it('payment summary aggregates submissions, decisions, and verified amount', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/payments`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('submissions');
    expect(res.body.data).toHaveProperty('decisions');
    expect(res.body.data.verifiedAmount).toBe('0');
  });

  it('attendance summary reports attended/confirmed and percentage', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/attendance`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.confirmedRegistrations).toBe(2);
    expect(res.body.data.attended).toBe(1);
    expect(res.body.data.attendancePercentage).toBe(50);
    expect(res.body.data.byMethod.QR).toBe(1);
  });

  it('committee task summary reports counts by status', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/committees`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.committees).toBe(1);
    expect(res.body.data.totalTasks).toBe(2);
    expect(res.body.data.byStatus.DONE).toBe(1);
    expect(res.body.data.byStatus.TODO).toBe(1);
  });

  it('a student participant cannot read aggregate reports (404)', async () => {
    const token = await helpers.token(ids.student);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/registrations`).set(auth(token));
    expect([403, 404]).toContain(res.status);
  });

  it('an organizer of another event cannot read these reports (404)', async () => {
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/registrations`).set(auth(token));
    expect([403, 404]).toContain(res.status);
  });

  it('unauthenticated report requests are rejected (401)', async () => {
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/registrations`);
    expect(res.status).toBe(401);
  });

  it('CSV export sanitises formula-injection payloads', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/participants.csv`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');

    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('Student Name,Student ID,Registration Status,Payment Status,Registered At');

    // The malicious name must be neutralised.
    expect(res.text).toContain("'=HYPERLINK");
    expect(res.text).toContain("'=1+1");
    // No cell may begin with a raw formula trigger.
    for (const line of lines.slice(1)) {
      const firstCell = line.split(',')[0];
      expect(firstCell.startsWith('=')).toBe(false);
    }
  });

  it('CSV export is audited', async () => {
    const audit = await prisma.auditLog.findFirst({ where: { action: 'report.export', targetId: ids.event } });
    expect(audit).not.toBeNull();
    expect(audit.actorId).toBe(ids.organizer);
  });

  it('PDF downloads are audited', async () => {
    const res = await request(app)
      .get(`/api/v1/events/${ids.event}/reports/attendance.pdf`)
      .set('Authorization', `Bearer ${await helpers.token(ids.organizer)}`);
    expect(res.status).toBe(200);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'report.export', targetId: ids.event }, orderBy: { createdAt: 'desc' } });
    // Two confirmed participants are listed; one of them checked in.
    expect(audit.afterSummary).toMatchObject({ report: 'attendance', format: 'pdf', rows: 2 });
  });

  it('CSV export enforces the same permissions (student denied)', async () => {
    const token = await helpers.token(ids.student);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/participants.csv`).set(auth(token));
    expect([403, 404]).toContain(res.status);
    expect(res.text).not.toContain('HYPERLINK');
  });

  it('CSV export for another department event is denied', async () => {
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app).get(`/api/v1/events/${ids.event}/reports/participants.csv`).set(auth(token));
    expect([403, 404]).toContain(res.status);
  });
});
