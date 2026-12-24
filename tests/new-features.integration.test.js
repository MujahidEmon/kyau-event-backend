import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  super: 'nf-super@kyau.edu.bd',
  deptAdmin: 'nf-deptadmin@kyau.edu.bd',
  organizer: 'nf-organizer@kyau.edu.bd',
  s1: 'nf-student1@kyau.edu.bd',
  s2: 'nf-student2@kyau.edu.bd',
  s3: 'nf-student3@kyau.edu.bd',
  outsider: 'nf-outsider@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'NF Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.feedbackSubmission.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.feedbackQuestion.deleteMany({ where: { form: { is: { eventId: { in: eventIds } } } } });
    await prisma.eventFeedbackForm.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.certificate.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventCertificateConfig.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registrationAnswer.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eventIds } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'NF Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'nf-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['NFD1', 'NFD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'nf-access-secret-0123456789';
  process.env.ALLOW_SELF_REGISTRATION = 'true';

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

  const d1 = await prisma.department.create({ data: { name: 'NF Dept One', code: 'NFD1' } });
  const d2 = await prisma.department.create({ data: { name: 'NF Dept Two', code: 'NFD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId, roleName, roleDept = null) => {
    const user = await prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });
    if (roleName) {
      const role = await prisma.role.findUnique({ where: { name: roleName } });
      await prisma.userRole.create({ data: { userId: user.id, roleId: role.id, departmentId: roleDept } });
    }
    return user.id;
  };

  ids.super = await mk(EMAILS.super, 'NF Super', null, 'SUPER_ADMIN');
  ids.deptAdmin = await mk(EMAILS.deptAdmin, 'NF DeptAdmin', d1.id, 'DEPT_ADMIN', d1.id);
  ids.organizer = await mk(EMAILS.organizer, 'NF Organizer', d1.id, 'ORGANIZER', d1.id);
  ids.s1 = await mk(EMAILS.s1, 'NF Student 1', d1.id, 'STUDENT');
  ids.s2 = await mk(EMAILS.s2, 'NF Student 2', d1.id, 'STUDENT');
  ids.s3 = await mk(EMAILS.s3, 'NF Student 3', d1.id, 'STUDENT');
  ids.outsider = await mk(EMAILS.outsider, 'NF Outsider', d2.id, 'STUDENT');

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
  const rand = Math.random().toString(36).slice(2, 9);
  return prisma.event.create({
    data: {
      title: `NF Test ${rand}`,
      slug: `nf-test-${rand}`,
      description: 'New feature test event',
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
      requiresApproval: false,
      ...overrides,
    },
  });
}

async function registerAs(userId, eventId, body = {}) {
  const token = await helpers.token(userId);
  return request(app).post(`/api/v1/events/${eventId}/registrations`).set('Authorization', `Bearer ${token}`).send(body);
}

// ---------------------------------------------------------------------------

suite('New feature integration (real DB)', () => {
  describe('dashboard analytics', () => {
    it('institution overview for super admin', async () => {
      const event = await makeEvent();
      const token = await helpers.token(ids.super);
      const res = await request(app).get('/api/v1/dashboard').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.data.scope).toBe('INSTITUTION');
      expect(Array.isArray(res.body.data.departments)).toBe(true);
      expect(res.body.data.events.total).toBeGreaterThanOrEqual(1);
      expect(event.id).toBeTruthy();
    });

    it('department overview is scoped for a dept admin', async () => {
      await makeEvent();
      const token = await helpers.token(ids.deptAdmin);
      const res = await request(app).get('/api/v1/dashboard').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.data.scope).toBe('DEPARTMENTS');
      expect(res.body.data.departments.map((d) => d.id)).toContain(ids.d1);
      expect(res.body.data.departments.map((d) => d.id)).not.toContain(ids.d2);
    });

    it('a student gets an empty self-scope overview (no error)', async () => {
      const token = await helpers.token(ids.s1);
      const res = await request(app).get('/api/v1/dashboard').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.data.scope).toBe('NONE');
      expect(res.body.data.events.total).toBe(0);
    });

    it('department roll-up is 404 for an out-of-scope department', async () => {
      const token = await helpers.token(ids.deptAdmin);
      const res = await request(app).get(`/api/v1/dashboard/departments/${ids.d2}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    });

    it('institution report is super-admin only', async () => {
      const superToken = await helpers.token(ids.super);
      const ok = await request(app).get('/api/v1/dashboard/institution').set('Authorization', `Bearer ${superToken}`);
      expect(ok.status).toBe(200);
      expect(Array.isArray(ok.body.data.departments)).toBe(true);

      const deptToken = await helpers.token(ids.deptAdmin);
      const denied = await request(app).get('/api/v1/dashboard/institution').set('Authorization', `Bearer ${deptToken}`);
      expect(denied.status).toBe(403);
    });

    it('department report endpoint is scoped', async () => {
      const token = await helpers.token(ids.deptAdmin);
      const ok = await request(app).get(`/api/v1/reports/departments/${ids.d1}/summary`).set('Authorization', `Bearer ${token}`);
      expect(ok.status).toBe(200);
      expect(ok.body.data.department.id).toBe(ids.d1);

      const denied = await request(app).get(`/api/v1/reports/departments/${ids.d2}/summary`).set('Authorization', `Bearer ${token}`);
      expect(denied.status).toBe(404);
    });
  });

  describe('feedback', () => {
    it('configures a form, accepts one submission, and summarises', async () => {
      const event = await makeEvent();
      const staff = await helpers.token(ids.deptAdmin);

      const put = await request(app)
        .put(`/api/v1/events/${event.id}/feedback-form`)
        .set('Authorization', `Bearer ${staff}`)
        .send({
          isEnabled: true,
          questions: [
            { label: 'Overall rating', questionType: 'RATING', isRequired: true },
            { label: 'Anything else?', questionType: 'TEXT', isRequired: false },
          ],
        });
      expect(put.status).toBe(200);
      const ratingQ = put.body.data.questions.find((q) => q.questionType === 'RATING');
      const textQ = put.body.data.questions.find((q) => q.questionType === 'TEXT');

      const reg = await registerAs(ids.s1, event.id);
      expect(reg.status).toBe(201);
      expect(reg.body.data.status).toBe('CONFIRMED');

      // Participants can read the form.
      const student = await helpers.token(ids.s1);
      const form = await request(app).get(`/api/v1/events/${event.id}/feedback-form`).set('Authorization', `Bearer ${student}`);
      expect(form.status).toBe(200);
      expect(form.body.data.questions).toHaveLength(2);

      const submit = await request(app)
        .post(`/api/v1/events/${event.id}/feedback`)
        .set('Authorization', `Bearer ${student}`)
        .send({
          answers: [
            { questionId: ratingQ.id, rating: 5 },
            { questionId: textQ.id, value: 'Great event' },
          ],
        });
      expect(submit.status).toBe(201);

      // Duplicate submission rejected.
      const dup = await request(app)
        .post(`/api/v1/events/${event.id}/feedback`)
        .set('Authorization', `Bearer ${student}`)
        .send({ answers: [{ questionId: ratingQ.id, rating: 4 }] });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('feedback_already_submitted');

      // Form is locked once submissions exist.
      const relock = await request(app)
        .put(`/api/v1/events/${event.id}/feedback-form`)
        .set('Authorization', `Bearer ${staff}`)
        .send({ questions: [{ label: 'Another question', questionType: 'TEXT' }] });
      expect(relock.status).toBe(409);

      const summary = await request(app)
        .get(`/api/v1/events/${event.id}/feedback/summary`)
        .set('Authorization', `Bearer ${staff}`);
      expect(summary.status).toBe(200);
      expect(summary.body.data.submissions).toBe(1);
      const ratingSummary = summary.body.data.questions.find((q) => q.id === ratingQ.id);
      expect(ratingSummary.average).toBe(5);
    });

    it('rejects a submission from a non-participant', async () => {
      const event = await makeEvent();
      const staff = await helpers.token(ids.deptAdmin);
      const put = await request(app)
        .put(`/api/v1/events/${event.id}/feedback-form`)
        .set('Authorization', `Bearer ${staff}`)
        .send({ questions: [{ label: 'Rating', questionType: 'RATING', isRequired: true }] });

      const student = await helpers.token(ids.s2);
      const res = await request(app)
        .post(`/api/v1/events/${event.id}/feedback`)
        .set('Authorization', `Bearer ${student}`)
        .send({ answers: [{ questionId: put.body.data.questions[0].id, rating: 4 }] });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('not_eligible');
    });

    it('summary requires feedback:read_summary', async () => {
      const event = await makeEvent();
      const student = await helpers.token(ids.s1);
      const res = await request(app).get(`/api/v1/events/${event.id}/feedback/summary`).set('Authorization', `Bearer ${student}`);
      expect(res.status).toBe(403);
    });
  });

  describe('certificates', () => {
    async function configure(eventId, overrides = {}) {
      const staff = await helpers.token(ids.deptAdmin);
      return request(app)
        .put(`/api/v1/events/${eventId}/certificate-config`)
        .set('Authorization', `Bearer ${staff}`)
        .send({ enabled: true, title: 'Certificate of Participation', minAttendancePercentage: 0, ...overrides });
    }

    it('issues, verifies, downloads, revokes and reissues', async () => {
      const event = await makeEvent();
      expect((await configure(event.id)).status).toBe(200);

      const reg = await registerAs(ids.s1, event.id);
      const staff = await helpers.token(ids.deptAdmin);
      const regId = reg.body.data.id ?? (await prisma.registration.findFirst({
        where: { eventId: event.id, userId: ids.s1 },
        select: { id: true },
      }))?.id;
      expect(regId).toBeTruthy();
      await prisma.attendanceRecord.create({
        data: {
          registrationId: regId,
          eventId: event.id,
          method: 'MANUAL',
          checkedInById: ids.deptAdmin,
          checkedInAt: new Date(),
        },
      });

      const issue = await request(app)
        .post(`/api/v1/registrations/${regId}/certificate`)
        .set('Authorization', `Bearer ${staff}`);
      expect(issue.status).toBe(201);
      expect(issue.body.data.certificateNumber).toMatch(/^KYAU-/);
      const cert = issue.body.data;

      // Duplicate issue blocked.
      const dup = await request(app)
        .post(`/api/v1/registrations/${regId}/certificate`)
        .set('Authorization', `Bearer ${staff}`);
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('certificate_already_issued');

      // Owner can read it; another student gets 404.
      const owner = await helpers.token(ids.s1);
      const mine = await request(app).get(`/api/v1/registrations/${regId}/certificate`).set('Authorization', `Bearer ${owner}`);
      expect(mine.status).toBe(200);

      const other = await helpers.token(ids.s2);
      const notMine = await request(app).get(`/api/v1/registrations/${regId}/certificate`).set('Authorization', `Bearer ${other}`);
      expect(notMine.status).toBe(404);

      // Public verification needs no auth.
      const verify = await request(app).get(`/api/v1/certificates/verify/${cert.verificationCode}`);
      expect(verify.status).toBe(200);
      expect(verify.body.data.valid).toBe(true);

      // PDF download.
      const download = await request(app)
        .get(`/api/v1/certificates/${cert.id}/download`)
        .set('Authorization', `Bearer ${owner}`);
      expect(download.status).toBe(200);
      expect(download.headers['content-type']).toContain('application/pdf');
      expect(download.body.slice(0, 5).toString()).toBe('%PDF-');

      // Revoke → verification reports invalid.
      const revoke = await request(app)
        .post(`/api/v1/certificates/${cert.id}/revoke`)
        .set('Authorization', `Bearer ${staff}`)
        .send({ reason: 'Issued in error' });
      expect(revoke.status).toBe(200);
      expect(revoke.body.data.status).toBe('REVOKED');

      const verifyRevoked = await request(app).get(`/api/v1/certificates/verify/${cert.verificationCode}`);
      expect(verifyRevoked.body.data.valid).toBe(false);

      // Reissue creates a new ACTIVE certificate.
      const reissue = await request(app)
        .post(`/api/v1/certificates/${cert.id}/reissue`)
        .set('Authorization', `Bearer ${staff}`);
      expect(reissue.status).toBe(201);
      expect(reissue.body.data.status).toBe('ACTIVE');
      expect(reissue.body.data.reissuedFromId).toBe(cert.id);
      expect(reissue.body.data.id).not.toBe(cert.id);
    });

    it('enforces attendance eligibility', async () => {
      const event = await makeEvent();
      expect((await configure(event.id, { minAttendancePercentage: 100 })).status).toBe(200);
      const reg = await registerAs(ids.s2, event.id);
      const staff = await helpers.token(ids.deptAdmin);

      const issue = await request(app)
        .post(`/api/v1/registrations/${reg.body.data.id}/certificate`)
        .set('Authorization', `Bearer ${staff}`);
      expect(issue.status).toBe(422);
      expect(issue.body.code).toBe('not_eligible');
    });

    it('rejects issuance when certificates are not enabled', async () => {
      const event = await makeEvent();
      const reg = await registerAs(ids.s3, event.id);
      const staff = await helpers.token(ids.deptAdmin);
      const issue = await request(app)
        .post(`/api/v1/registrations/${reg.body.data.id}/certificate`)
        .set('Authorization', `Bearer ${staff}`);
      expect(issue.status).toBe(409);
      expect(issue.body.code).toBe('certificate_disabled');
    });
  });

  describe('no waiting list or self-cancellation in this version', () => {
    it('refuses registration for a full event, even if an old row allows a waitlist', async () => {
      const event = await makeEvent({ capacity: 1, allowWaitlist: true });
      expect((await registerAs(ids.s1, event.id)).status).toBe(201);
      const second = await registerAs(ids.s2, event.id);
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('capacity_exceeded');

      const detail = await request(app).get(`/api/v1/events/${event.id}`);
      expect(detail.body.data.allowWaitlist).toBe(false);
    });

    it('has no waitlist or cancel route', async () => {
      const event = await makeEvent();
      const reg = await registerAs(ids.s1, event.id);
      const own = await helpers.token(ids.s1);
      const staff = await helpers.token(ids.deptAdmin);
      for (const [action, token] of [['cancel', own], ['waitlist', staff]]) {
        const res = await request(app)
          .post(`/api/v1/registrations/${reg.body.data.id}/${action}`)
          .set('Authorization', `Bearer ${token}`)
          .send({});
        expect(res.status).toBe(404);
      }
    });

    it('staff can still settle WAITLISTED rows left by an earlier version', async () => {
      const event = await makeEvent({ capacity: 1 });
      const mk = (userId) =>
        prisma.registration.create({ data: { eventId: event.id, userId, status: 'WAITLISTED', paymentStatus: 'WAIVED', registeredAt: new Date() } });
      const [a, b] = [await mk(ids.s1), await mk(ids.s2)];
      const staff = await helpers.token(ids.deptAdmin);
      const act = (id, action, body = {}) =>
        request(app).post(`/api/v1/registrations/${id}/${action}`).set('Authorization', `Bearer ${staff}`).send(body);

      expect((await act(a.id, 'approve')).status).toBe(200);
      const full = await act(b.id, 'approve');
      expect(full.body.code).toBe('capacity_exceeded');
      expect((await act(b.id, 'reject', { reason: 'Not needed' })).status).toBe(200);
      expect((await prisma.event.findUnique({ where: { id: event.id } })).registeredCount).toBe(1);
    });
  });

  describe('password reset and self-registration', () => {
    it('admin-issued reset token sets a new password exactly once', async () => {
      const superToken = await helpers.token(ids.super);
      const issue = await request(app)
        .post(`/api/v1/users/${ids.s3}/password-reset`)
        .set('Authorization', `Bearer ${superToken}`);
      expect(issue.status).toBe(200);
      const { token } = issue.body.data;

      const reset = await request(app).post('/api/v1/auth/password/reset').send({ token, newPassword: 'NewPass12345' });
      expect(reset.status).toBe(204);

      const login = await request(app).post('/api/v1/auth/login').send({ email: EMAILS.s3, password: 'NewPass12345' });
      expect(login.status).toBe(200);

      // Reusing the token fails.
      const reuse = await request(app).post('/api/v1/auth/password/reset').send({ token, newPassword: 'AnotherPass123' });
      expect(reuse.status).toBe(400);
    });

    it('a dept admin cannot reset a user in another department', async () => {
      const deptToken = await helpers.token(ids.deptAdmin);
      const allowed = await request(app)
        .post(`/api/v1/users/${ids.s1}/password-reset`)
        .set('Authorization', `Bearer ${deptToken}`);
      expect(allowed.status).toBe(200);

      const denied = await request(app)
        .post(`/api/v1/users/${ids.outsider}/password-reset`)
        .set('Authorization', `Bearer ${deptToken}`);
      expect(denied.status).toBe(404);
    });

    it('self-registration creates a PENDING student that needs activation', async () => {
      const email = 'nf-selfreg@kyau.edu.bd';
      const reg = await request(app)
        .post('/api/v1/auth/register')
        .send({ fullName: 'NF Self Reg', email, password: 'SelfPass12345' });
      expect(reg.status).toBe(201);
      expect(reg.body.data.status).toBe('PENDING');

      // Cannot log in until activated.
      const loginPending = await request(app).post('/api/v1/auth/login').send({ email, password: 'SelfPass12345' });
      expect(loginPending.status).toBe(401);

      // Duplicate rejected.
      const dup = await request(app)
        .post('/api/v1/auth/register')
        .send({ fullName: 'NF Self Reg', email, password: 'SelfPass12345' });
      expect(dup.status).toBe(409);

      // Super admin activates, then login works.
      const superToken = await helpers.token(ids.super);
      const activate = await request(app)
        .patch(`/api/v1/users/${reg.body.data.id}/status`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ status: 'ACTIVE' });
      expect(activate.status).toBe(200);

      const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'SelfPass12345' });
      expect(login.status).toBe(200);
    });
  });
});
