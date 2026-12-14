import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  organizer: 'ss-organizer@kyau.edu.bd',
  outsider: 'ss-outsider@kyau.edu.bd',
  student: 'ss-student@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'SS Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    const links = await prisma.eventSpeaker.findMany({ where: { eventId: { in: eventIds } }, select: { speakerId: true } });
    const speakerIds = links.map((l) => l.speakerId);
    if (speakerIds.length) {
      await prisma.eventSpeaker.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.speaker.deleteMany({ where: { id: { in: speakerIds } } });
    }
    await prisma.eventSession.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'SS Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'ss-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['SSD1', 'SSD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ss-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'SS Dept One', code: 'SSD1' } });
  const d2 = await prisma.department.create({ data: { name: 'SS Dept Two', code: 'SSD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });
  const org = await mk(EMAILS.organizer, 'SS Organizer', d1.id);
  const out = await mk(EMAILS.outsider, 'SS Outsider', d2.id);
  const stu = await mk(EMAILS.student, 'SS Student', d1.id);
  Object.assign(ids, { organizer: org.id, outsider: out.id, student: stu.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: stu.id, roleId: await roleId('STUDENT') } });
  await prisma.userRole.create({ data: { userId: out.id, roleId: await roleId('STUDENT') } });

  ids.categoryId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const event = await prisma.event.create({
    data: {
      title: 'SS Test Seminar',
      slug: `ss-test-${Math.random().toString(36).slice(2, 8)}`,
      description: 'sessions test',
      categoryId: ids.categoryId,
      departmentId: d1.id,
      createdById: org.id,
      status: 'DRAFT',
      visibility: 'PUBLIC',
      venue: 'Hall',
      startAt: new Date(now + 10 * 864e5),
      endAt: new Date(now + 10 * 864e5 + 8 * 3600e3),
      registrationOpenAt: new Date(now + 5 * 864e5),
      registrationCloseAt: new Date(now + 9 * 864e5),
      capacity: 50,
      registeredCount: 0,
      requiresApproval: false,
    },
  });
  ids.eventId = event.id;

  // Reads/operational rights come from an event assignment, not the department
  // role (ROLE-PERMISSIONS: ORGANIZER role grants create/update only).
  await prisma.eventAssignment.create({
    data: { eventId: event.id, userId: org.id, assignmentType: 'ORGANIZER' },
  });
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

suite('Event sessions & speakers (real DB)', () => {
  let orgToken;
  let studentToken;
  let outsiderToken;
  let sessionId;
  let speakerId;

  beforeAll(async () => {
    orgToken = await helpers.token(ids.organizer);
    studentToken = await helpers.token(ids.student);
    outsiderToken = await helpers.token(ids.outsider);
  });

  it('creates a session as the organizer', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken))
      .send({
        title: 'Opening keynote',
        startAt: new Date(Date.now() + 10 * 864e5 + 3600e3).toISOString(),
        endAt: new Date(Date.now() + 10 * 864e5 + 3 * 3600e3).toISOString(),
        venue: 'Main Hall',
      });
    expect(res.status).toBe(201);
    expect(res.body.data.title).toBe('Opening keynote');
    expect(res.body.data.orderIndex).toBe(0);
    sessionId = res.body.data.id;
  });

  it('assigns the next orderIndex automatically', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken))
      .send({
        title: 'Second talk',
        startAt: new Date(Date.now() + 10 * 864e5 + 4 * 3600e3).toISOString(),
        endAt: new Date(Date.now() + 10 * 864e5 + 5 * 3600e3).toISOString(),
      });
    expect(res.status).toBe(201);
    expect(res.body.data.orderIndex).toBe(1);
  });

  it('rejects a session outside the event window (422)', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken))
      .send({
        title: 'Way too late',
        startAt: new Date(Date.now() + 30 * 864e5).toISOString(),
        endAt: new Date(Date.now() + 30 * 864e5 + 3600e3).toISOString(),
      });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('session_outside_event');
  });

  it('rejects an inverted time range (400)', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken))
      .send({
        title: 'Backwards',
        startAt: new Date(Date.now() + 10 * 864e5 + 5 * 3600e3).toISOString(),
        endAt: new Date(Date.now() + 10 * 864e5 + 4 * 3600e3).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it('lists sessions in order', async () => {
    const res = await request(app)
      .get(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].title).toBe('Opening keynote');
  });

  it('denies a student from creating a session (403)', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(studentToken))
      .send({
        title: 'Not allowed',
        startAt: new Date(Date.now() + 10 * 864e5 + 6 * 3600e3).toISOString(),
        endAt: new Date(Date.now() + 10 * 864e5 + 7 * 3600e3).toISOString(),
      });
    expect(res.status).toBe(403);
  });

  it('denies an outsider department organizer access (403/404)', async () => {
    const res = await request(app)
      .get(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(outsiderToken));
    expect([403, 404]).toContain(res.status);
  });

  it('updates a session', async () => {
    const res = await request(app)
      .patch(`/api/v1/events/${ids.eventId}/sessions/${sessionId}`)
      .set(auth(orgToken))
      .send({ venue: 'Auditorium B' });
    expect(res.status).toBe(200);
    expect(res.body.data.venue).toBe('Auditorium B');
  });

  it('adds a speaker linked to a session', async () => {
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventId}/speakers`)
      .set(auth(orgToken))
      .send({ name: 'Dr. Ayesha Rahman', designation: 'Professor', organization: 'KYAU', sessionId });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('Dr. Ayesha Rahman');
    expect(res.body.data.sessionId).toBe(sessionId);
    speakerId = res.body.data.id;
  });

  it('lists the session with its speaker attached', async () => {
    const res = await request(app)
      .get(`/api/v1/events/${ids.eventId}/sessions`)
      .set(auth(orgToken));
    const target = res.body.data.find((s) => s.id === sessionId);
    expect(target.speakers.map((s) => s.name)).toContain('Dr. Ayesha Rahman');
  });

  it('rejects a speaker linked to a session from another event (422)', async () => {
    const other = await prisma.event.create({
      data: {
        title: 'SS Test Other',
        slug: `ss-other-${Math.random().toString(36).slice(2, 8)}`,
        description: 'x',
        categoryId: ids.categoryId,
        departmentId: ids.d1,
        createdById: ids.organizer,
        startAt: new Date(Date.now() + 20 * 864e5),
        endAt: new Date(Date.now() + 20 * 864e5 + 3600e3),
        registrationOpenAt: new Date(Date.now() + 15 * 864e5),
        registrationCloseAt: new Date(Date.now() + 19 * 864e5),
        capacity: 10,
        requiresApproval: false,
      },
    });
    await prisma.eventAssignment.create({
      data: { eventId: other.id, userId: ids.organizer, assignmentType: 'ORGANIZER' },
    });
    const res = await request(app)
      .post(`/api/v1/events/${other.id}/speakers`)
      .set(auth(orgToken))
      .send({ name: 'Cross event', sessionId });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('invalid_session');
  });

  it('updates a speaker', async () => {
    const res = await request(app)
      .patch(`/api/v1/events/${ids.eventId}/speakers/${speakerId}`)
      .set(auth(orgToken))
      .send({ designation: 'Dean' });
    expect(res.status).toBe(200);
    expect(res.body.data.designation).toBe('Dean');
  });

  it('removes a speaker and its record', async () => {
    const res = await request(app)
      .delete(`/api/v1/events/${ids.eventId}/speakers/${speakerId}`)
      .set(auth(orgToken));
    expect(res.status).toBe(204);
    const gone = await prisma.speaker.findUnique({ where: { id: speakerId } });
    expect(gone).toBeNull();
  });

  it('deletes a session', async () => {
    const res = await request(app)
      .delete(`/api/v1/events/${ids.eventId}/sessions/${sessionId}`)
      .set(auth(orgToken));
    expect(res.status).toBe(204);
  });

  it('requires authentication', async () => {
    const res = await request(app).get(`/api/v1/events/${ids.eventId}/sessions`);
    expect(res.status).toBe(401);
  });
});
