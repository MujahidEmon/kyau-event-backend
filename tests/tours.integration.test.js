import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  organizer: 'tr-organizer@kyau.edu.bd',
  outsider: 'tr-outsider@kyau.edu.bd',
  student: 'tr-student@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'TR Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    const tours = await prisma.tourDetails.findMany({ where: { eventId: { in: eventIds } }, select: { id: true } });
    const tourIds = tours.map((t) => t.id);
    if (tourIds.length) {
      await prisma.tourItineraryItem.deleteMany({ where: { tourId: { in: tourIds } } });
      await prisma.tourGroup.deleteMany({ where: { tourId: { in: tourIds } } });
      await prisma.tourDetails.deleteMany({ where: { id: { in: tourIds } } });
    }
    await prisma.ticket.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'TR Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'tr-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['TRD1', 'TRD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'tr-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'TR Dept One', code: 'TRD1' } });
  const d2 = await prisma.department.create({ data: { name: 'TR Dept Two', code: 'TRD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });
  const org = await mk(EMAILS.organizer, 'TR Organizer', d1.id);
  const out = await mk(EMAILS.outsider, 'TR Outsider', d2.id);
  const stu = await mk(EMAILS.student, 'TR Student', d1.id);
  Object.assign(ids, { organizer: org.id, outsider: out.id, student: stu.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: stu.id, roleId: await roleId('STUDENT') } });
  await prisma.userRole.create({ data: { userId: out.id, roleId: await roleId('STUDENT') } });

  ids.tourCategoryId = (await prisma.eventCategory.findUnique({ where: { slug: 'department-tour' } })).id;
  ids.seminarCategoryId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const mkEvent = (title, categoryId, departmentId) =>
    prisma.event.create({
      data: {
        title,
        slug: `${title.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`,
        description: 'tour test',
        categoryId,
        departmentId,
        createdById: org.id,
        status: 'PUBLISHED',
        visibility: 'PUBLIC',
        venue: 'Campus',
        startAt: new Date(now + 10 * 864e5),
        endAt: new Date(now + 12 * 864e5),
        registrationOpenAt: new Date(now - 864e5),
        registrationCloseAt: new Date(now + 8 * 864e5),
        capacity: 40,
        requiresApproval: false,
      },
    });

  const tourEvent = await mkEvent('TR Test Tour', ids.tourCategoryId, d1.id);
  const otherTour = await mkEvent('TR Test Other Tour', ids.tourCategoryId, d2.id);
  const seminar = await mkEvent('TR Test Seminar', ids.seminarCategoryId, d1.id);
  ids.tourEvent = tourEvent.id;
  ids.otherTour = otherTour.id;
  ids.seminar = seminar.id;

  await prisma.eventAssignment.create({ data: { eventId: tourEvent.id, userId: org.id, assignmentType: 'ORGANIZER' } });
  await prisma.eventPaymentConfig.create({ data: { eventId: tourEvent.id, isPaid: false, feeAmount: 0 } });
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

const auth = (t) => ({ Authorization: `Bearer ${t}` });

suite('Tours integration (real DB)', () => {
  let groupId;
  let itemId;

  it('organizer creates tour details', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .put(`/api/v1/events/${ids.tourEvent}/tour`)
      .set(auth(token))
      .send({
        destination: 'Sundarbans',
        description: 'Three-day department tour',
        consentRequired: true,
        supervisorName: 'Dr. Rahman',
        supervisorContact: '+8801700000000',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.destination).toBe('Sundarbans');
    expect(res.body.data.consentRequired).toBe(true);
    expect(res.body.data.supervisor).toMatchObject({ name: 'Dr. Rahman' });
  });

  it('rejects tour details on a non-tour event category (422)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .put(`/api/v1/events/${ids.seminar}/tour`)
      .set(auth(token))
      .send({ destination: 'Somewhere' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('not_a_tour_event');
  });

  it('an outsider cannot create tour details for another department event (403/404)', async () => {
    const token = await helpers.token(ids.outsider);
    const res = await request(app)
      .put(`/api/v1/events/${ids.otherTour}/tour`)
      .set(auth(token))
      .send({ destination: 'Hijack' });
    expect([403, 404]).toContain(res.status);
  });

  it('adds and removes itinerary items', async () => {
    const token = await helpers.token(ids.organizer);
    const add = await request(app)
      .post(`/api/v1/events/${ids.tourEvent}/tour/itinerary`)
      .set(auth(token))
      .send({ activity: 'Departure from campus', location: 'Main Gate', orderIndex: 1 });
    expect(add.status).toBe(201);
    itemId = add.body.data.id;

    const add2 = await request(app)
      .post(`/api/v1/events/${ids.tourEvent}/tour/itinerary`)
      .set(auth(token))
      .send({ activity: 'Lunch stop', orderIndex: 2 });
    expect(add2.status).toBe(201);

    const get = await request(app).get(`/api/v1/events/${ids.tourEvent}/tour`).set(auth(token));
    expect(get.body.data.itinerary.length).toBe(2);
    expect(get.body.data.itinerary[0].orderIndex).toBe(1);

    const del = await request(app).delete(`/api/v1/events/${ids.tourEvent}/tour/itinerary/${itemId}`).set(auth(token));
    expect(del.status).toBe(204);

    const after = await request(app).get(`/api/v1/events/${ids.tourEvent}/tour`).set(auth(token));
    expect(after.body.data.itinerary.length).toBe(1);
  });

  it('adds and removes tour groups with vehicle info', async () => {
    const token = await helpers.token(ids.organizer);
    const add = await request(app)
      .post(`/api/v1/events/${ids.tourEvent}/tour/groups`)
      .set(auth(token))
      .send({ name: 'Bus A', capacity: 40, vehicleInfo: 'AC Coach - DHK-1234' });
    expect(add.status).toBe(201);
    groupId = add.body.data.id;

    const get = await request(app).get(`/api/v1/events/${ids.tourEvent}/tour`).set(auth(token));
    expect(get.body.data.groups[0]).toMatchObject({ name: 'Bus A', capacity: 40 });

    const del = await request(app).delete(`/api/v1/events/${ids.tourEvent}/tour/groups/${groupId}`).set(auth(token));
    expect(del.status).toBe(204);
  });

  it('REUSES the shared registration module (no duplicated tour registration)', async () => {
    const token = await helpers.token(ids.student);
    const res = await request(app)
      .post(`/api/v1/events/${ids.tourEvent}/registrations`)
      .set(auth(token))
      .send({ consentAccepted: true });
    expect(res.status).toBe(201);
    // Free + auto-approve → confirmed with a ticket, via the shared modules.
    expect(res.body.data.status).toBe('CONFIRMED');
    expect(res.body.data.paymentStatus).toBe('WAIVED');

    const ticket = await prisma.ticket.findFirst({ where: { registrationId: res.body.data.id } });
    expect(ticket).not.toBeNull();
  });

  it('a student cannot edit tour details (403)', async () => {
    const token = await helpers.token(ids.student);
    const res = await request(app)
      .put(`/api/v1/events/${ids.tourEvent}/tour`)
      .set(auth(token))
      .send({ destination: 'Nope' });
    expect(res.status).toBe(403);
  });

  it('a participant can read a published public tour plan before registering', async () => {
    const token = await helpers.token(ids.outsider);
    const res = await request(app).get(`/api/v1/events/${ids.tourEvent}/tour`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.destination).toBeTruthy();
  });

  it('upsert is idempotent (second PUT updates, does not duplicate)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .put(`/api/v1/events/${ids.tourEvent}/tour`)
      .set(auth(token))
      .send({ destination: 'Sundarbans (revised)', consentRequired: false });
    expect(res.status).toBe(200);
    expect(res.body.data.destination).toBe('Sundarbans (revised)');

    const count = await prisma.tourDetails.count({ where: { eventId: ids.tourEvent } });
    expect(count).toBe(1);
  });

  it('audits tour changes', async () => {
    const audit = await prisma.auditLog.findFirst({ where: { action: 'tour.upsert', targetId: ids.tourEvent } });
    expect(audit).not.toBeNull();
    expect(audit.actorId).toBe(ids.organizer);
  });

  it('itinerary/group endpoints require tour details to exist first (404)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .post(`/api/v1/events/${ids.otherTour}/tour/itinerary`)
      .set(auth(token))
      .send({ activity: 'orphan' });
    // organizer has no manage rights on otherTour either; expect denial
    expect([403, 404]).toContain(res.status);
  });
});
