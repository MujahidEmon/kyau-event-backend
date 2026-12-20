import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

/**
 * Venue catalogue + room allocation integration tests (real PostgreSQL).
 *
 * Verifies the product requirement:
 *   - Super Admin maintains the venue catalogue manually.
 *   - Only a Head of Department (DEPT_ADMIN bound to the event's department)
 *     may request a room for a department event.
 *   - Only a Super Admin may approve/reject.
 *   - Only an APPROVED allocation makes the room show as booked.
 *   - Overlapping approved bookings of one room are impossible.
 */
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'ven-super@kyau.edu.bd',
  hodA: 'ven-hod-a@kyau.edu.bd',
  hodB: 'ven-hod-b@kyau.edu.bd',
  organizerA: 'ven-org-a@kyau.edu.bd',
  student: 'ven-student@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({
    where: { title: { startsWith: 'VEN Test' } },
    select: { id: true },
  });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.venueAllocation.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventStatusHistory.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.notification.deleteMany({ where: { data: { path: ['eventId'], string_contains: '' } } }).catch(() => {});
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  }
  await prisma.venueAllocation.deleteMany({ where: { requestedBy: { email: { in: Object.values(EMAILS) } } } });
  await prisma.venue.deleteMany({ where: { createdBy: { email: { in: Object.values(EMAILS) } } } });
  await prisma.notification.deleteMany({ where: { user: { email: { in: Object.values(EMAILS) } } } });
  await prisma.auditLog.deleteMany({ where: { actor: { email: { in: Object.values(EMAILS) } } } });
  await prisma.userRole.deleteMany({ where: { user: { email: { in: Object.values(EMAILS) } } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: { in: ['VEND1', 'VEND2'] } } });
}

async function mkUser(email, name, departmentId) {
  const { hashPassword } = helpers;
  return prisma.user.create({
    data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
  });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ven-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma();
  app = createApp();
  helpers = {
    hashPassword,
    token: async (userId) => {
      const u = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
      return signAccessToken({ userId, tokenVersion: u.tokenVersion });
    },
  };

  await cleanup();

  const d1 = await prisma.department.create({ data: { name: 'VEN Dept One', code: 'VEND1' } });
  const d2 = await prisma.department.create({ data: { name: 'VEN Dept Two', code: 'VEND2' } });
  Object.assign(ids, { d1: d1.id, d2: d2.id });

  const su = await mkUser(EMAILS.superAdmin, 'VEN Super', null);
  const hodA = await mkUser(EMAILS.hodA, 'VEN HoD A', d1.id);
  const hodB = await mkUser(EMAILS.hodB, 'VEN HoD B', d2.id);
  const orgA = await mkUser(EMAILS.organizerA, 'VEN Org A', d1.id);
  const st = await mkUser(EMAILS.student, 'VEN Student', d1.id);
  Object.assign(ids, { su: su.id, hodA: hodA.id, hodB: hodB.id, orgA: orgA.id, st: st.id });

  const roleId = async (n) => (await prisma.role.findUnique({ where: { name: n } })).id;
  await prisma.userRole.create({ data: { userId: su.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: hodA.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: hodB.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: orgA.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: st.id, roleId: await roleId('STUDENT') } });

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

const auth = (t) => ({ Authorization: `Bearer ${t}` });

function eventBody(overrides = {}) {
  const now = Date.now();
  return {
    title: `VEN Test ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Venue integration test',
    categoryId: ids.seminarId,
    departmentId: ids.d1,
    startAt: new Date(now + 10 * 864e5).toISOString(),
    endAt: new Date(now + 10 * 864e5 + 4 * 36e5).toISOString(),
    registrationOpenAt: new Date(now - 864e5).toISOString(),
    registrationCloseAt: new Date(now + 8 * 864e5).toISOString(),
    capacity: 100,
    requiresApproval: false,
    ...overrides,
  };
}

async function createVenue(token, body) {
  return request(app).post('/api/v1/venues').set(auth(token)).send(body);
}

async function createEvent(overrides, token) {
  const t = token ?? (await helpers.token(ids.hodA));
  return request(app).post('/api/v1/events').set(auth(t)).send(eventBody(overrides));
}

/** Make an event publishable: submit → approve(super) → approved. */
async function driveToApproved(eventId) {
  const hod = await helpers.token(ids.hodA);
  const su = await helpers.token(ids.su);
  await request(app).post(`/api/v1/events/${eventId}/submit`).set(auth(hod));
  await request(app).post(`/api/v1/events/${eventId}/approve`).set(auth(su)).send({});
}

suite('Venues & room allocation (real DB)', () => {
  // ------------------------------------------------------------ CATALOGUE
  it('Super Admin can add a venue manually; it appears in the catalogue as unbooked', async () => {
    const su = await helpers.token(ids.su);
    const res = await createVenue(su, { name: 'VEN Main Auditorium', location: 'Admin Building', capacity: 500 });
    expect(res.status).toBe(201);
    expect(res.body.data.booked).toBe(false);
    expect(res.body.data.nextBooking).toBeNull();
    ids.auditorium = res.body.data.id;

    const list = await request(app).get('/api/v1/venues?q=VEN').set(auth(su));
    expect(list.status).toBe(200);
    expect(list.body.data.some((v) => v.id === ids.auditorium)).toBe(true);
  });

  it('every authenticated user (including students) can read the venue catalogue', async () => {
    const st = await helpers.token(ids.st);
    const res = await request(app).get('/api/v1/venues').set(auth(st));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('a non-super-admin cannot create a venue (403)', async () => {
    const hod = await helpers.token(ids.hodA);
    const res = await createVenue(hod, { name: 'VEN Sneaky Room' });
    expect(res.status).toBe(403);
  });

  it('duplicate university-wide venue names are rejected (409)', async () => {
    const su = await helpers.token(ids.su);
    const first = await createVenue(su, { name: 'VEN Dup Hall' });
    expect(first.status).toBe(201);
    const dup = await createVenue(su, { name: 'VEN Dup Hall' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('venue_name_taken');
  });

  // -------------------------------------------------------------- REQUEST
  it('Head of Department can request a venue for a department event (PENDING)', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Seminar Room', departmentId: ids.d1 });

    const created = await createEvent();
    expect(created.status).toBe(201);
    ids.requestEvent = created.body.data.id;

    const hod = await helpers.token(ids.hodA);
    const req = await request(app)
      .post(`/api/v1/events/${ids.requestEvent}/allocations`)
      .set(auth(hod))
      .send({ venueId: venue.body.data.id, purpose: 'Annual seminar' });

    expect(req.status).toBe(201);
    expect(req.body.data.status).toBe('PENDING');
    expect(req.body.data.venueId).toBe(venue.body.data.id);
    ids.firstAllocation = req.body.data.id;
    ids.seminarRoom = venue.body.data.id;
  });

  it('an assigned organizer (not HoD) cannot request a venue (403)', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Org Room', departmentId: ids.d1 });
    const created = await createEvent();
    const eventId = created.body.data.id;

    // Give the organizer an assignment on this event.
    await prisma.eventAssignment.create({
      data: { eventId, userId: ids.orgA, assignmentType: 'ORGANIZER' },
    });

    const org = await helpers.token(ids.orgA);
    const res = await request(app)
      .post(`/api/v1/events/${eventId}/allocations`)
      .set(auth(org))
      .send({ venueId: venue.body.data.id });
    expect(res.status).toBe(403);
  });

  it('a HoD of another department cannot request a venue for this event (403/404)', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Cross Dept Room', departmentId: ids.d1 });
    const created = await createEvent();
    const eventId = created.body.data.id;

    const hodB = await helpers.token(ids.hodB);
    const res = await request(app)
      .post(`/api/v1/events/${eventId}/allocations`)
      .set(auth(hodB))
      .send({ venueId: venue.body.data.id });
    expect([403, 404]).toContain(res.status);
  });

  it('a student cannot request a venue (403)', async () => {
    const st = await helpers.token(ids.st);
    const res = await request(app)
      .post(`/api/v1/events/${ids.requestEvent}/allocations`)
      .set(auth(st))
      .send({ venueId: ids.seminarRoom });
    expect(res.status).toBe(403);
  });

  // ------------------------------------------------------------- APPROVAL
  it('PENDING request does NOT mark the room as booked', async () => {
    const su = await helpers.token(ids.su);
    const detail = await request(app).get(`/api/v1/venues/${ids.seminarRoom}`).set(auth(su));
    expect(detail.status).toBe(200);
    expect(detail.body.data.booked).toBe(false);
    expect(detail.body.data.nextBooking).toBeNull();
  });

  it('only a Super Admin can approve (HoD is denied)', async () => {
    const hod = await helpers.token(ids.hodA);
    const res = await request(app)
      .post(`/api/v1/venue-allocations/${ids.firstAllocation}/approve`)
      .set(auth(hod))
      .send({});
    expect(res.status).toBe(403);
  });

  it('Super Admin approval makes the room show as booked and sets it on the event', async () => {
    const su = await helpers.token(ids.su);
    const res = await request(app)
      .post(`/api/v1/venue-allocations/${ids.firstAllocation}/approve`)
      .set(auth(su))
      .send({ note: 'Approved by registrar' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('APPROVED');
    expect(res.body.data.reviewedBy.id).toBe(ids.su);

    // The event now references the room.
    const event = await request(app).get(`/api/v1/events/${ids.requestEvent}`).set(auth(su));
    expect(event.body.data.venueId).toBe(ids.seminarRoom);
    expect(event.body.data.venueRef.name).toBe('VEN Seminar Room');

    // The venue shows it as booked in the near future.
    const venue = await request(app).get(`/api/v1/venues/${ids.seminarRoom}`).set(auth(su));
    expect(venue.body.data.nextBooking).not.toBeNull();
    expect(venue.body.data.nextBooking.eventId).toBe(ids.requestEvent);
  });

  // ----------------------------------------------------------- CONFLICTS
  it('a second event cannot book the same room for an overlapping time (409)', async () => {
    const created = await createEvent({ startAt: new Date(Date.now() + 10 * 864e5 + 36e5).toISOString(), endAt: new Date(Date.now() + 10 * 864e5 + 5 * 36e5).toISOString() });
    const eventId = created.body.data.id;

    const hod = await helpers.token(ids.hodA);
    const res = await request(app)
      .post(`/api/v1/events/${eventId}/allocations`)
      .set(auth(hod))
      .send({ venueId: ids.seminarRoom });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('venue_unavailable');
  });

  it('the same event cannot hold two requests for the same room (409)', async () => {
    const hod = await helpers.token(ids.hodA);
    const res = await request(app)
      .post(`/api/v1/events/${ids.requestEvent}/allocations`)
      .set(auth(hod))
      .send({ venueId: ids.seminarRoom });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('allocation_duplicate');
  });

  it('availability endpoint reports the conflict', async () => {
    const hod = await helpers.token(ids.hodA);
    // The approved booking spans the requestEvent window: now+10d .. +4h.
    const from = new Date(Date.now() + 10 * 864e5 + 1 * 36e5).toISOString();
    const to = new Date(Date.now() + 10 * 864e5 + 2 * 36e5).toISOString();
    const res = await request(app)
      .get(`/api/v1/venues/availability?venueId=${ids.seminarRoom}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      .set(auth(hod));
    expect(res.status).toBe(200);
    expect(res.body.data.available).toBe(false);
    expect(res.body.data.conflict.eventId).toBe(ids.requestEvent);
  });

  // ---------------------------------------------------------- REJECTION
  it('Super Admin can reject a request with a note, and the room stays free', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Reject Room', departmentId: ids.d1 });
    const created = await createEvent({ startAt: new Date(Date.now() + 20 * 864e5).toISOString(), endAt: new Date(Date.now() + 20 * 864e5 + 36e5).toISOString() });
    const eventId = created.body.data.id;

    const hod = await helpers.token(ids.hodA);
    const req = await request(app)
      .post(`/api/v1/events/${eventId}/allocations`)
      .set(auth(hod))
      .send({ venueId: venue.body.data.id });
    expect(req.status).toBe(201);

    const rejected = await request(app)
      .post(`/api/v1/venue-allocations/${req.body.data.id}/reject`)
      .set(auth(su))
      .send({ note: 'Room under renovation that week' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe('REJECTED');

    const detail = await request(app).get(`/api/v1/venues/${venue.body.data.id}`).set(auth(su));
    expect(detail.body.data.booked).toBe(false);
    expect(detail.body.data.nextBooking).toBeNull();
  });

  it('rejecting requires a note (400)', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Note Room', departmentId: ids.d1 });
    const created = await createEvent({ startAt: new Date(Date.now() + 21 * 864e5).toISOString(), endAt: new Date(Date.now() + 21 * 864e5 + 36e5).toISOString() });
    const hod = await helpers.token(ids.hodA);
    const req = await request(app)
      .post(`/api/v1/events/${created.body.data.id}/allocations`)
      .set(auth(hod))
      .send({ venueId: venue.body.data.id });

    const res = await request(app)
      .post(`/api/v1/venue-allocations/${req.body.data.id}/reject`)
      .set(auth(su))
      .send({});
    expect(res.status).toBe(400);
  });

  // ---------------------------------------------------------- CANCELLATION
  it('the HoD can cancel an approved booking, which frees the room', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Cancel Room', departmentId: ids.d1 });
    const start = new Date(Date.now() + 30 * 864e5);
    const created = await createEvent({ startAt: start.toISOString(), endAt: new Date(start.getTime() + 36e5).toISOString() });
    const eventId = created.body.data.id;

    const hod = await helpers.token(ids.hodA);
    const req = await request(app)
      .post(`/api/v1/events/${eventId}/allocations`)
      .set(auth(hod))
      .send({ venueId: venue.body.data.id });
    await request(app).post(`/api/v1/venue-allocations/${req.body.data.id}/approve`).set(auth(su)).send({});

    const before = await request(app).get(`/api/v1/venues/${venue.body.data.id}`).set(auth(su));
    expect(before.body.data.nextBooking).not.toBeNull();

    const cancelled = await request(app)
      .post(`/api/v1/venue-allocations/${req.body.data.id}/cancel`)
      .set(auth(hod))
      .send({ reason: 'Event postponed' });
    // A HoD lacks venue:approve but holds venue:cancel, so cancellation is allowed.
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('CANCELLED');

    const after = await request(app).get(`/api/v1/venues/${venue.body.data.id}`).set(auth(su));
    expect(after.body.data.booked).toBe(false);
    expect(after.body.data.nextBooking).toBeNull();

    const event = await request(app).get(`/api/v1/events/${eventId}`).set(auth(su));
    expect(event.body.data.venueId).toBeNull();
  });

  // ------------------------------------------------------------- PUBLISH
  it('approving an event automatically books its managed venue and allows publishing', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Publish Room', departmentId: ids.d1 });
    const start = new Date(Date.now() + 40 * 864e5);
    const created = await createEvent({
      venueId: venue.body.data.id,
      visibility: 'PUBLIC',
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 36e5).toISOString(),
    });
    const eventId = created.body.data.id;
    expect(created.status).toBe(201);

    await driveToApproved(eventId);

    // Approval books the managed venue automatically.
    const booked = await request(app).get(`/api/v1/venues/${venue.body.data.id}`).set(auth(su));
    expect(booked.body.data.nextBooking?.eventId).toBe(eventId);

    const hod = await helpers.token(ids.hodA);
    const res = await request(app).post(`/api/v1/events/${eventId}/publish`).set(auth(hod));
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('PUBLISHED');
  });

  it('an event can still be published with a free-text venue only', async () => {
    const created = await createEvent({ venue: 'Outside Campus Ground', visibility: 'PUBLIC' });
    const eventId = created.body.data.id;
    await driveToApproved(eventId);
    const hod = await helpers.token(ids.hodA);
    const res = await request(app).post(`/api/v1/events/${eventId}/publish`).set(auth(hod));
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('PUBLISHED');
  });

  // ----------------------------------------------------------- DEACTIVATE
  it('a venue with an upcoming approved booking cannot be deactivated (409)', async () => {
    const su = await helpers.token(ids.su);
    const res = await request(app).delete(`/api/v1/venues/${ids.seminarRoom}`).set(auth(su));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('venue_has_active_bookings');
  });

  it('an unused venue can be deactivated and then cannot be requested', async () => {
    const su = await helpers.token(ids.su);
    const venue = await createVenue(su, { name: 'VEN Unused Room', departmentId: ids.d1 });
    const del = await request(app).delete(`/api/v1/venues/${venue.body.data.id}`).set(auth(su));
    expect(del.status).toBe(200);
    expect(del.body.data.status).toBe('INACTIVE');

    const created = await createEvent({ startAt: new Date(Date.now() + 50 * 864e5).toISOString(), endAt: new Date(Date.now() + 50 * 864e5 + 36e5).toISOString() });
    const hod = await helpers.token(ids.hodA);
    const req = await request(app)
      .post(`/api/v1/events/${created.body.data.id}/allocations`)
      .set(auth(hod))
      .send({ venueId: venue.body.data.id });
    expect(req.status).toBe(422);
    expect(req.body.code).toBe('venue_inactive');
  });

  // -------------------------------------------------------------- LISTING
  it('the allocation list is scoped: HoD A sees own department, HoD B does not', async () => {
    const hodA = await helpers.token(ids.hodA);
    const listA = await request(app).get('/api/v1/venue-allocations').set(auth(hodA));
    expect(listA.status).toBe(200);
    expect(listA.body.data.every((a) => a.departmentId === ids.d1)).toBe(true);

    const hodB = await helpers.token(ids.hodB);
    const listB = await request(app).get('/api/v1/venue-allocations').set(auth(hodB));
    expect(listB.status).toBe(200);
    expect(listB.body.data.every((a) => a.departmentId === ids.d2)).toBe(true);
    expect(listB.body.data.some((a) => a.id === ids.firstAllocation)).toBe(false);
  });
});
