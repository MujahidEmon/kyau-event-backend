import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { waitForCondition } from './helpers/wait.js';
import { PNG_BYTES } from './helpers/files.js';

/** Regression tests for the problems found in the pre-launch backend audit. */

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const R = Math.random().toString(36).slice(2, 8);
const DAY = 864e5;
const now = Date.now();
const MISSING = '11111111-1111-4111-8111-111111111111';

let app;
let prisma;
let sign;
let counter = 0;
const u = {};
const ids = {};

const call = (method, path, user, body) => {
  const req = request(app)[method](`/api/v1${path}`);
  if (user) req.set('Authorization', `Bearer ${sign({ userId: user.id, tokenVersion: user.tokenVersion })}`);
  return body === undefined ? req : req.send(body);
};

async function makeUser(roleName, departmentId, roleDepartmentId = null) {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `lf${counter}-${R}@example.invalid`,
      fullName: `LF User ${counter}`,
      phone: '01700000000',
      passwordHash: 'x',
      status: 'ACTIVE',
      departmentId,
    },
  });
  const role = await prisma.role.findUnique({ where: { name: roleName } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id, departmentId: roleDepartmentId } });
  return user;
}

function makeEvent(overrides = {}) {
  counter += 1;
  return prisma.event.create({
    data: {
      title: `LF Test ${counter} ${R}`,
      slug: `lf-${counter}-${R}`,
      description: 'd',
      categoryId: ids.seminar,
      departmentId: ids.d1,
      createdById: u.faculty.id,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      audience: 'UNIVERSITY',
      venue: 'Hall',
      startAt: new Date(now + 10 * DAY),
      endAt: new Date(now + 10 * DAY + 36e5),
      registrationOpenAt: new Date(now - DAY),
      registrationCloseAt: new Date(now + 8 * DAY),
      capacity: 50,
      requiresApproval: false,
      ...overrides,
    },
  });
}

const register = (event, user, body = {}) => call('post', `/events/${event.id}/registrations`, user, body);

async function cleanup() {
  const where = { eventId: { in: (await prisma.event.findMany({ where: { slug: { endsWith: `-${R}` } }, select: { id: true } })).map((e) => e.id) } };
  const viaReg = { registration: where };
  await prisma.feedbackSubmission.deleteMany({ where });
  await prisma.certificate.deleteMany({ where });
  await prisma.attendanceCorrection.deleteMany({ where });
  await prisma.attendanceRecord.deleteMany({ where });
  await prisma.paymentSubmission.deleteMany({ where: viaReg });
  await prisma.registrationDocument.deleteMany({ where: viaReg });
  await prisma.registrationStatusHistory.deleteMany({ where: viaReg });
  await prisma.ticket.deleteMany({ where: viaReg });
  await prisma.registration.deleteMany({ where });
  await prisma.event.deleteMany({ where: { id: where.eventId } });
  await prisma.mediaAsset.deleteMany({ where: { owner: { email: { endsWith: `-${R}@example.invalid` } } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${R}@example.invalid` } } });
  await prisma.department.deleteMany({ where: { code: { endsWith: R } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'lf-access-secret-0123456789';
  ({ signAccessToken: sign } = await import('../src/modules/auth/token.service.js'));
  prisma = (await import('../src/config/prisma.js')).getPrisma();
  app = (await import('../src/app.js')).createApp();

  ids.d1 = (await prisma.department.create({ data: { name: `LF One ${R}`, code: `L1${R}` } })).id;
  ids.d2 = (await prisma.department.create({ data: { name: `LF Two ${R}`, code: `L2${R}` } })).id;
  ids.seminar = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
  ids.tour = (await prisma.eventCategory.findUnique({ where: { slug: 'department-tour' } })).id;
  u.super = await makeUser('SUPER_ADMIN', null);
  u.hod = await makeUser('DEPT_ADMIN', ids.d1, ids.d1);
  u.faculty = await makeUser('FACULTY', ids.d1, ids.d1);
  u.faculty2 = await makeUser('FACULTY', ids.d2, ids.d2); // department without an HOD
  u.s1 = await makeUser('STUDENT', ids.d1);
  u.s2 = await makeUser('STUDENT', ids.d1);
  u.outsider = await makeUser('STUDENT', ids.d2);
  u.guest = await makeUser('GUEST', null);
});

afterAll(async () => {
  if (!prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

suite('Pre-launch fixes (real DB)', () => {
  it('exports every participant, not just the first 100', async () => {
    const event = await makeEvent({ capacity: 500 });
    const people = await prisma.user.createManyAndReturn({
      data: Array.from({ length: 130 }, (_, i) => ({
        email: `lfb${i}-${R}@example.invalid`, fullName: `Bulk ${i}`, passwordHash: 'x', status: 'ACTIVE',
      })),
      select: { id: true },
    });
    await prisma.registration.createMany({
      data: people.map((p) => ({ eventId: event.id, userId: p.id, status: 'CONFIRMED', registeredAt: new Date() })),
    });
    const res = await call('get', `/events/${event.id}/reports/participants.csv`, u.hod);
    expect(res.status).toBe(200);
    expect(res.text.trim().split('\n')).toHaveLength(131);
  });

  it('a private event cannot be joined by id; guests-only audiences are enforced', async () => {
    expect((await register(await makeEvent({ visibility: 'PRIVATE' }), u.s1)).status).toBe(404);
    const event = await makeEvent({ audience: 'DEPARTMENT_AND_GUESTS' });
    expect((await register(event, u.outsider)).body.code).toBe('department_restricted');
    expect((await register(event, u.s1)).status).toBe(201);
    expect((await register(event, u.guest)).status).toBe(201);
  });

  it('a faculty rewrite after HOD approval returns to the HOD; an HOD edit does not', async () => {
    const event = await makeEvent({ status: 'PENDING_SUPER_ADMIN_APPROVAL' });
    const byHod = await call('patch', `/events/${event.id}`, u.hod, { title: `LF hod edit ${R}` });
    expect(byHod.body.data.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');
    const byFaculty = await call('patch', `/events/${event.id}`, u.faculty, { description: 'Something else entirely' });
    expect(byFaculty.status).toBe(200);
    expect(byFaculty.body.data.status).toBe('PENDING_HOD_APPROVAL');
  });

  it('a department without an HOD is not stuck', async () => {
    const draft = await makeEvent({ status: 'DRAFT', departmentId: ids.d2, createdById: u.faculty2.id });
    const submitted = await call('post', `/events/${draft.id}/submit`, u.faculty2);
    expect(submitted.body.data.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');

    const stranded = await makeEvent({ status: 'PENDING_HOD_APPROVAL', departmentId: ids.d2, createdById: u.faculty2.id });
    expect((await call('post', `/events/${stranded.id}/hod-approve`, u.super, {})).status).toBe(200);

    const normal = await makeEvent({ status: 'PENDING_HOD_APPROVAL' });
    expect((await call('post', `/events/${normal.id}/hod-approve`, u.super, {})).status).toBe(403);
  });

  it('the deadline can be extended after people register', async () => {
    const event = await makeEvent();
    await register(event, u.s1);
    const res = await call('patch', `/events/${event.id}/registration-window`, u.hod, {
      registrationCloseAt: new Date(now + 9 * DAY).toISOString(),
    });
    expect(res.status).toBe(200);
  });

  describe('payments', () => {
    let event;
    beforeAll(async () => {
      event = await makeEvent();
      await prisma.eventPaymentConfig.create({
        data: { eventId: event.id, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false },
      });
    });

    it('needs a transaction ID, rejects reuse, and forbids reviewing your own', async () => {
      const [a, b] = [await register(event, u.s1), await register(event, u.s2)];
      const pay = (reg, user, body) => call('post', `/registrations/${reg.body.data.id}/payments`, user, { amount: 500, method: 'BKASH', ...body });

      expect((await pay(a, u.s1, { paymentInfo: 'paid already' })).status).toBe(400);
      const ok = await pay(a, u.s1, { paymentInfo: 'from 017', reference: 'LF9X7K2Q' + R });
      expect(ok.status).toBe(201);
      expect((await pay(b, u.s2, { paymentInfo: 'from 018', reference: 'lf9x-7k2q' + R })).status).toBe(409);

      await prisma.eventAssignment.create({ data: { eventId: event.id, userId: u.s1.id, assignmentType: 'PAYMENT_VERIFIER' } });
      const self = await call('post', `/payment-submissions/${ok.body.data.id}/verify`, u.s1, {});
      expect(self.status).toBe(403);
      expect(self.body.code).toBe('self_review_forbidden');

      // Accepted money cannot be refunded, so the seat cannot be taken away.
      await prisma.registration.update({ where: { id: a.body.data.id }, data: { status: 'APPROVED', paymentStatus: 'VERIFIED' } });
      const reject = await call('post', `/registrations/${a.body.data.id}/reject`, u.hod, { reason: 'Changed our mind' });
      expect(reject.body.code).toBe('payment_already_verified');
    });
  });

  it('an approved but unpaid registration can be rejected, freeing the seat', async () => {
    const event = await makeEvent({ requiresApproval: true });
    const reg = await register(event, u.s1);
    await prisma.registration.update({ where: { id: reg.body.data.id }, data: { status: 'APPROVED', paymentStatus: 'UNPAID' } });
    const res = await call('post', `/registrations/${reg.body.data.id}/reject`, u.hod, { reason: 'Never paid' });
    expect(res.status).toBe(200);
    expect((await prisma.event.findUnique({ where: { id: event.id } })).registeredCount).toBe(0);
  });

  it('a tour that needs consent refuses registration without it and records it', async () => {
    const event = await makeEvent({ categoryId: ids.tour });
    await prisma.tourDetails.create({ data: { eventId: event.id, destination: 'X', consentRequired: true } });
    expect((await register(event, u.s1)).body.code).toBe('consent_required');
    const ok = await register(event, u.s1, { consentAccepted: true });
    expect(ok.status).toBe(201);
    const history = await prisma.registrationStatusHistory.findFirst({ where: { registrationId: ok.body.data.id } });
    expect(history.reason).toBe('Tour consent accepted');
  });

  it('volunteer coordinators cannot see or search contact details', async () => {
    const event = await makeEvent();
    await prisma.eventAssignment.create({ data: { eventId: event.id, userId: u.s1.id, assignmentType: 'VOLUNTEER_COORDINATOR' } });
    const list = await call('get', `/events/${event.id}/assignable-users?q=LF%20User`, u.s1);
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(list.body.data.every((x) => x.email === null && x.phone === null)).toBe(true);
    const byPhone = await call('get', `/events/${event.id}/assignable-users?q=01700000000`, u.s1);
    expect(byPhone.body.data).toHaveLength(0);
    const manager = await call('get', `/events/${event.id}/assignable-users?q=LF%20User`, u.hod);
    expect(manager.body.data.some((x) => x.email)).toBe(true);
  });

  it('shows anonymous comments, and a used form can be closed but not rewritten', async () => {
    const event = await makeEvent({ startAt: new Date(now - 36e5), endAt: new Date(now + 36e5), registrationCloseAt: new Date(now - 72e5) });
    await prisma.registration.create({ data: { eventId: event.id, userId: u.s1.id, status: 'CONFIRMED', registeredAt: new Date() } });
    const form = { isEnabled: true, questions: [{ label: 'Comments', questionType: 'TEXT', isRequired: true }] };
    const put = (body) => call('put', `/events/${event.id}/feedback-form`, u.hod, body);
    const questionId = (await put(form)).body.data.questions[0].id;
    expect((await call('post', `/events/${event.id}/feedback`, u.s1, { answers: [{ questionId, value: 'Great talk' }] })).status).toBe(201);

    const summary = await call('get', `/events/${event.id}/feedback/summary`, u.hod);
    expect(JSON.stringify(summary.body)).toContain('Great talk');
    expect(JSON.stringify(summary.body)).not.toContain(u.s1.fullName);

    expect((await put({ ...form, isEnabled: false })).body.data.isEnabled).toBe(false);
    const rewrite = await put({ ...form, questions: [{ ...form.questions[0], label: 'Different' }] });
    expect(rewrite.body.code).toBe('feedback_has_submissions');
  });

  it('certificates: notifies, blocks a second active copy, and ends with the attendance', async () => {
    const event = await makeEvent({ startAt: new Date(now - 36e5), endAt: new Date(now + 36e5), registrationCloseAt: new Date(now - 72e5) });
    await prisma.eventCertificateConfig.create({ data: { eventId: event.id, enabled: true, title: 'C', minAttendancePercentage: 0 } });
    const reg = await prisma.registration.create({ data: { eventId: event.id, userId: u.s1.id, status: 'CONFIRMED', registeredAt: new Date() } });
    const attendance = await prisma.attendanceRecord.create({
      data: { registrationId: reg.id, eventId: event.id, method: 'MANUAL', checkedInById: u.hod.id, checkedInAt: new Date() },
    });
    const issued = await call('post', `/registrations/${reg.id}/certificate`, u.hod);
    expect(issued.status).toBe(201);
    const notified = () => prisma.notification.count({ where: { userId: u.s1.id, type: 'CERTIFICATE_ISSUED' } });
    expect(await waitForCondition(async () => (await notified()) === 1)).toBe(true);

    const reissue = () => call('post', `/certificates/${issued.body.data.id}/reissue`, u.hod);
    expect((await reissue()).status).toBeLessThan(300);
    expect((await reissue()).status).toBe(409);

    const undo = await call('post', `/attendance/${attendance.id}/corrections`, u.hod, { correctionType: 'UNDO', reason: 'mistaken scan' });
    expect(undo.status).toBeLessThan(300);
    expect(await prisma.certificate.count({ where: { registrationId: reg.id, status: 'ACTIVE' } })).toBe(0);
  });

  it('checks file contents and lets reviewers open a participant document', async () => {
    const upload = (bytes) =>
      call('post', '/media/uploads', u.s1).field('purpose', 'REGISTRATION_DOCUMENT').attach('file', bytes, { filename: 'a.png', contentType: 'image/png' });
    const fake = await upload(Buffer.from('<html>not an image</html>'));
    expect(fake.status).toBe(400);
    expect(fake.body.errors[0].code).toBe('invalid_file_content');

    const mediaId = (await upload(PNG_BYTES)).body.data.id;
    expect((await register(await makeEvent(), u.s1, { documentMediaIds: [mediaId] })).status).toBe(201);
    expect((await call('get', `/media/${mediaId}/content`, u.hod)).status).toBe(200);
    for (const user of [u.s2, u.faculty2]) {
      expect((await call('get', `/media/${mediaId}/content`, user)).status).toBe(403);
    }
  });

  it('bad references are client errors, and optional fields can be cleared', async () => {
    const event = await makeEvent({ contactEmail: 'a@example.invalid' });
    expect((await call('patch', `/events/${event.id}`, u.faculty, { coverMediaId: MISSING })).status).toBe(422);
    expect((await call('get', '/media/abc', u.s1)).status).toBe(400);
    const cleared = await call('patch', `/events/${event.id}`, u.faculty, { contactEmail: null, coverMediaId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.contactEmail).toBeNull();
  });
});
