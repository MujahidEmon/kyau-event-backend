import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

// Super Admin reviews other people's events, venue bookings show who holds them,
// and report PDFs follow each report's own permission.
const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;

let app;
let prisma;
const users = {};
const tokens = {};
const ids = {};
const DAY = 864e5;
const HOUR = 36e5;

async function cleanup() {
  const event = { title: { startsWith: 'SR Test' } };
  await prisma.attendanceRecord.deleteMany({ where: { event } });
  await prisma.paymentSubmission.deleteMany({ where: { registration: { event } } });
  await prisma.registration.deleteMany({ where: { event } });
  await prisma.venueAllocation.deleteMany({ where: { event } });
  await prisma.event.deleteMany({ where: event });
  await prisma.auditLog.deleteMany({ where: { actor: { email: { startsWith: 'sr-' } } } });
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: 'sr-' } } } });
  await prisma.venue.deleteMany({ where: { name: 'SR Hall' } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'sr-' } } });
  await prisma.department.deleteMany({ where: { code: 'SRD' } });
}

const as = (who, method, path, body) => {
  const call = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
  return body ? call.send(body) : call;
};
const pdf = (who, kind, eventId = ids.event) =>
  as(who, 'get', `/events/${eventId}/reports/${kind}.pdf`).buffer(true).parse((res, done) => {
    const parts = [];
    res.on('data', (part) => parts.push(part));
    res.on('end', () => done(null, Buffer.concat(parts)));
  });

const makeEvent = (title, creator, extra = {}) =>
  prisma.event.create({
    data: {
      title: `SR Test ${title}`,
      slug: `sr-test-${title.toLowerCase().replace(/\W+/g, '-')}`,
      description: 'x',
      categoryId: ids.category,
      departmentId: ids.department,
      createdById: users[creator].id,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      venue: 'SR Hall',
      venueId: ids.venue,
      startAt: new Date(ids.start),
      endAt: new Date(ids.start + 2 * HOUR),
      registrationOpenAt: new Date(Date.now() - DAY),
      registrationCloseAt: new Date(ids.start - DAY),
      capacity: 50,
      requiresApproval: false,
      ...extra,
    },
  });

suite('super admin review role, venue bookings and report PDFs', () => {
  beforeAll(async () => {
    const { getPrisma } = await import('../src/config/prisma.js');
    const { signAccessToken } = await import('../src/modules/auth/token.service.js');
    const { createApp } = await import('../src/app.js');
    prisma = getPrisma();
    app = createApp();
    await cleanup();

    ids.start = Math.ceil(Date.now() / DAY) * DAY + 10 * DAY;
    ids.department = (await prisma.department.create({ data: { name: 'SR Department', code: 'SRD' } })).id;
    ids.category = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
    for (const [key, role] of [
      ['root', 'SUPER_ADMIN'],
      ['faculty', 'FACULTY'],
      ['scanner', 'STUDENT'],
      ['verifier', 'STUDENT'],
      ['student', 'STUDENT'],
    ]) {
      const user = await prisma.user.create({
        data: { email: `sr-${key}@kyau.edu.bd`, fullName: key === 'faculty' ? 'Dr প্রিয়া Rahman' : `SR ${key}`, passwordHash: 'x', status: 'ACTIVE', departmentId: role === 'SUPER_ADMIN' ? null : ids.department },
      });
      const { id: roleId } = await prisma.role.findUnique({ where: { name: role } });
      await prisma.userRole.create({ data: { userId: user.id, roleId, departmentId: role === 'FACULTY' ? ids.department : null } });
      users[key] = user;
      tokens[key] = signAccessToken({ userId: user.id, tokenVersion: user.tokenVersion });
    }
    ids.venue = (await prisma.venue.create({ data: { name: 'SR Hall' } })).id;
    ids.event = (await makeEvent('Published', 'faculty')).id;
    ids.pending = (await makeEvent('Pending', 'faculty', { status: 'PENDING_SUPER_ADMIN_APPROVAL', venueId: null })).id;
    ids.own = (await makeEvent('Own', 'root', { departmentId: null, venueId: null })).id;
    await prisma.eventAssignment.createMany({
      data: [
        { eventId: ids.event, userId: users.scanner.id, assignmentType: 'SCANNER' },
        { eventId: ids.event, userId: users.verifier.id, assignmentType: 'PAYMENT_VERIFIER' },
        // Exports another event, so the coarse route check alone would let them in.
        { eventId: ids.own, userId: users.scanner.id, assignmentType: 'EVENT_ORGANIZER' },
      ],
    });
    await prisma.venueAllocation.create({
      data: {
        venueId: ids.venue, eventId: ids.event, departmentId: ids.department, requestedById: users.root.id,
        status: 'APPROVED', startAt: new Date(ids.start), endAt: new Date(ids.start + 2 * HOUR),
      },
    });
    const registration = await prisma.registration.create({
      data: { eventId: ids.event, userId: users.student.id, status: 'CONFIRMED', paymentStatus: 'VERIFIED', registeredAt: new Date() },
    });
    ids.registration = registration.id;
    ids.attendance = (await prisma.attendanceRecord.create({
      data: { registrationId: registration.id, eventId: ids.event, method: 'QR', checkedInById: users.scanner.id, checkedInAt: new Date() },
    })).id;
    ids.payment = (await prisma.paymentSubmission.create({
      data: { registrationId: registration.id, method: 'BKASH', amount: 500, referenceRaw: 'SRTRX1', referenceNormalized: 'SRTRX1', status: 'VERIFIED', submittedAt: new Date() },
    })).id;
  });

  afterAll(async () => {
    if (prisma) await cleanup();
  });

  it('stops a Super Admin from changing or running an event somebody else created', async () => {
    const event = `/events/${ids.event}`;
    for (const [method, path, body] of [
      ['patch', event, { title: 'Changed by root' }],
      ['patch', `${event}/registration-window`, { registrationCloseAt: new Date(ids.start - 2 * DAY).toISOString() }],
      ['post', `${event}/cancel`, { reason: 'Not my event' }],
      ['post', `${event}/sessions`, { title: 'Talk', startAt: new Date(ids.start).toISOString(), endAt: new Date(ids.start + HOUR).toISOString() }],
      ['post', `${event}/assignments`, { userId: users.student.id, assignmentType: 'VOLUNTEER' }],
      ['put', `${event}/payment-config`, { isPaid: false, feeAmount: 0 }],
      ['post', `/registrations/${ids.registration}/reject`, { reason: 'Not my event' }],
      ['post', `/payment-submissions/${ids.payment}/verify`, {}],
      ['post', `/attendance/${ids.attendance}/corrections`, { correctionType: 'UNDO', reason: 'Not my event' }],
    ]) {
      const res = await as('root', method, path, body);
      expect([path, res.status, res.body.code], JSON.stringify(res.body)).toEqual([path, 403, 'super_admin_review_only']);
    }
    expect((await prisma.event.findUnique({ where: { id: ids.event } })).title).toBe('SR Test Published');
    expect((await as('root', 'get', `${event}/registrations`)).status).toBe(200);
  });

  it('still lets a Super Admin edit their own event and lets the owner edit theirs', async () => {
    expect((await as('root', 'patch', `/events/${ids.own}`, { capacity: 60 })).status).toBe(200);
    expect((await as('faculty', 'patch', `/events/${ids.event}`, { contactPhone: '01700000000' })).status).toBe(200);
  });

  it('needs a reason to reject, and stores it', async () => {
    expect((await as('root', 'post', `/events/${ids.pending}/reject`, {})).status).toBe(400);
    const res = await as('root', 'post', `/events/${ids.pending}/reject`, { reason: 'Budget is missing' });
    expect([res.status, res.body.data.status]).toEqual([200, 'REJECTED']);
    const row = await prisma.eventStatusHistory.findFirst({ where: { eventId: ids.pending, toStatus: 'REJECTED' } });
    expect(row.reason).toBe('Budget is missing');
  });

  it('tells clients which events a Super Admin may manage', async () => {
    const { permissions, scopes } = (await as('root', 'get', '/auth/me')).body.data;
    expect(permissions).toContain('*');
    expect(scopes.global).toEqual(expect.arrayContaining(['event:approve', 'event:reject', 'event:read_any', 'report:export', 'venue:manage']));
    expect(scopes.global).not.toContain('*');
    expect(scopes.global).not.toContain('event:update');
    expect(scopes.events).toEqual({ [ids.own]: ['*'] });
  });

  it('shows who booked a venue to event creators only', async () => {
    const day = `from=${new Date(ids.start).toISOString()}&to=${new Date(ids.start + DAY).toISOString()}`;
    const path = `/venues/${ids.venue}/schedule?${day}`;
    const [booking] = (await as('faculty', 'get', path)).body.data.bookings;
    // The event's creator, not the Super Admin whose approval made the booking.
    expect(booking.bookedBy).toEqual({ name: 'Dr প্রিয়া Rahman', department: 'SRD' });
    expect(booking.event).toEqual({ id: ids.event, title: 'SR Test Published', slug: 'sr-test-published' });
    const seenByStudent = (await as('student', 'get', path)).body.data.bookings[0];
    expect(seenByStudent.startAt).toBe(booking.startAt);
    expect(seenByStudent).not.toHaveProperty('bookedBy');
    const nextDay = `/venues/${ids.venue}/schedule?from=${new Date(ids.start + DAY).toISOString()}&to=${new Date(ids.start + 2 * DAY).toISOString()}`;
    expect((await as('faculty', 'get', nextDay)).body.data.bookings).toEqual([]);
  });

  it('gives each report PDF only to the roles that may read it', async () => {
    const allowed = {
      root: ['summary', 'attendance', 'participants', 'payments'],
      faculty: ['summary', 'attendance', 'participants'],
      verifier: ['payments'],
      scanner: [],
      student: [],
    };
    for (const [who, kinds] of Object.entries(allowed)) {
      for (const kind of ['summary', 'attendance', 'participants', 'payments']) {
        const res = await pdf(who, kind);
        if (kinds.includes(kind)) {
          expect([who, kind, res.status, res.headers['content-type']]).toEqual([who, kind, 200, 'application/pdf']);
          expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
          expect(res.headers['content-disposition']).toContain(`${kind}-sr-test-published.pdf`);
        } else {
          expect([who, kind, [403, 404].includes(res.status)]).toEqual([who, kind, true]);
        }
      }
    }
  });

  it('does not let someone who can export one event export another', async () => {
    const csv = (id) => as('scanner', 'get', `/events/${id}/reports/participants.csv`);
    expect((await csv(ids.own)).status).toBe(200);
    expect((await csv(ids.event)).status).toBe(404);
  });

  it('makes a PDF for an event with nothing in it yet', async () => {
    for (const kind of ['summary', 'attendance', 'participants', 'payments']) {
      expect((await pdf('scanner', kind, ids.own)).status).toBe(200);
    }
  });
});
