import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
const ids = {};
const EMAILS = {
  organizer: 'cm-organizer@kyau.edu.bd',
  lead: 'cm-lead@kyau.edu.bd',
  member: 'cm-member@kyau.edu.bd',
  outsider: 'cm-outsider@kyau.edu.bd',
  otherOrg: 'cm-otherorg@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'CM Test' } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length) {
    await prisma.committeeTask.deleteMany({ where: { committee: { eventId: { in: eventIds } } } });
    await prisma.committeeMember.deleteMany({ where: { committee: { eventId: { in: eventIds } } } });
    await prisma.committee.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  await prisma.event.deleteMany({ where: { title: { startsWith: 'CM Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'cm-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['CMD1', 'CMD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'cm-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'CM Dept One', code: 'CMD1' } });
  const d2 = await prisma.department.create({ data: { name: 'CM Dept Two', code: 'CMD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mk = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });
  const org = await mk(EMAILS.organizer, 'CM Organizer', d1.id);
  const lead = await mk(EMAILS.lead, 'CM Lead', d1.id);
  const member = await mk(EMAILS.member, 'CM Member', d1.id);
  const outsider = await mk(EMAILS.outsider, 'CM Outsider', d1.id);
  const otherOrg = await mk(EMAILS.otherOrg, 'CM Other Org', d2.id);
  Object.assign(ids, { organizer: org.id, lead: lead.id, member: member.id, outsider: outsider.id, otherOrg: otherOrg.id });

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: otherOrg.id, roleId: await roleId('ORGANIZER'), departmentId: d2.id } });
  for (const u of [lead, member, outsider]) {
    await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });
  }

  ids.seminarId = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  // Two events: eventA (organizer) and eventB (another organizer).
  const now = Date.now();
  const mkEvent = (title, departmentId, createdById) =>
    prisma.event.create({
      data: {
        title,
        slug: `${title.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`,
        description: 'committee test',
        categoryId: ids.seminarId,
        departmentId,
        createdById,
        status: 'PUBLISHED',
        visibility: 'PUBLIC',
        venue: 'Hall',
        startAt: new Date(now + 10 * 864e5),
        endAt: new Date(now + 10 * 864e5 + 36e5),
        registrationOpenAt: new Date(now - 864e5),
        registrationCloseAt: new Date(now + 8 * 864e5),
        capacity: 100,
        requiresApproval: false,
      },
    });
  const eventA = await mkEvent('CM Test Event A', d1.id, org.id);
  const eventB = await mkEvent('CM Test Event B', d2.id, otherOrg.id);
  ids.eventA = eventA.id;
  ids.eventB = eventB.id;

  // Organizer is assigned to event A only.
  await prisma.eventAssignment.create({ data: { eventId: eventA.id, userId: org.id, assignmentType: 'ORGANIZER' } });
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

suite('Committees integration (real DB)', () => {
  let committeeId;
  let taskId;

  it('organizer creates a committee for their event', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventA}/committees`)
      .set(auth(token))
      .send({ type: 'REGISTRATION', name: 'Registration Desk', description: 'Front desk' });
    expect(res.status).toBe(201);
    expect(res.body.data.type).toBe('REGISTRATION');
    committeeId = res.body.data.id;

    const audit = await prisma.auditLog.findFirst({ where: { action: 'committee.create', targetId: ids.eventA } });
    expect(audit).not.toBeNull();
  });

  it('an organizer of another event cannot create a committee here (403)', async () => {
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventA}/committees`)
      .set(auth(token))
      .send({ type: 'MEDIA' });
    expect(res.status).toBe(403);
  });

  it('adds a lead and a member, audited', async () => {
    const token = await helpers.token(ids.organizer);
    const lead = await request(app)
      .post(`/api/v1/committees/${committeeId}/members`)
      .set(auth(token))
      .send({ userId: ids.lead, roleInCommittee: 'LEAD' });
    expect(lead.status).toBe(201);

    const member = await request(app)
      .post(`/api/v1/committees/${committeeId}/members`)
      .set(auth(token))
      .send({ userId: ids.member, roleInCommittee: 'MEMBER' });
    expect(member.status).toBe(201);

    const audits = await prisma.auditLog.findMany({
      where: { action: 'committee.member.add', actorId: ids.organizer, afterSummary: { path: ['committeeId'], equals: committeeId } },
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects adding the same member twice (409)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .post(`/api/v1/committees/${committeeId}/members`)
      .set(auth(token))
      .send({ userId: ids.member });
    expect(res.status).toBe(409);
  });

  it('lead creates a task assigned to a committee member', async () => {
    const token = await helpers.token(ids.lead);
    const res = await request(app)
      .post(`/api/v1/committees/${committeeId}/tasks`)
      .set(auth(token))
      .send({ title: 'Print badges', assigneeId: ids.member, dueAt: new Date(Date.now() + 864e5).toISOString() });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('TODO');
    taskId = res.body.data.id;
  });

  it('rejects assigning a task to a non-member (409)', async () => {
    const token = await helpers.token(ids.lead);
    const res = await request(app)
      .post(`/api/v1/committees/${committeeId}/tasks`)
      .set(auth(token))
      .send({ title: 'Bad assignment', assigneeId: ids.outsider });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('assignee_not_member');
  });

  it('a plain member cannot create tasks (403 — only leads/managers)', async () => {
    const token = await helpers.token(ids.member);
    const res = await request(app)
      .post(`/api/v1/committees/${committeeId}/tasks`)
      .set(auth(token))
      .send({ title: 'Should fail' });
    expect(res.status).toBe(403);
  });

  it('a plain member can update ONLY status/notes on their own task', async () => {
    const token = await helpers.token(ids.member);
    const ok = await request(app)
      .patch(`/api/v1/tasks/${taskId}`)
      .set(auth(token))
      .send({ status: 'IN_PROGRESS', notes: 'working on it' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('IN_PROGRESS');

    // Attempting to change the title / reassign must be denied.
    const denied = await request(app)
      .patch(`/api/v1/tasks/${taskId}`)
      .set(auth(token))
      .send({ title: 'Renamed by member' });
    expect(denied.status).toBe(403);
  });

  it('a member cannot reassign their task to another user', async () => {
    const token = await helpers.token(ids.member);
    const res = await request(app)
      .patch(`/api/v1/tasks/${taskId}`)
      .set(auth(token))
      .send({ assigneeId: ids.lead });
    expect(res.status).toBe(403);
  });

  it('committee membership grants no event administration (least privilege)', async () => {
    const token = await helpers.token(ids.member);
    // Cannot edit the event
    const editEvent = await request(app)
      .patch(`/api/v1/events/${ids.eventA}`)
      .set(auth(token))
      .send({ description: 'hijacked' });
    expect(editEvent.status).toBe(403);

    // Cannot approve registrations
    const approve = await request(app)
      .post(`/api/v1/registrations/00000000-0000-0000-0000-000000000000/approve`)
      .set(auth(token));
    expect([403, 404]).toContain(approve.status);
  });

  it('the lead may edit any task field in their committee', async () => {
    const token = await helpers.token(ids.lead);
    const res = await request(app)
      .patch(`/api/v1/tasks/${taskId}`)
      .set(auth(token))
      .send({ title: 'Print badges (revised)', assigneeId: ids.member, status: 'DONE' });
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Print badges (revised)');
    expect(res.body.data.status).toBe('DONE');
  });

  it('a non-member route-level user cannot read the committee (403: no capability)', async () => {
    const token = await helpers.token(ids.outsider);
    const res = await request(app).get(`/api/v1/committees/${committeeId}`).set(auth(token));
    // A plain student holds no committee grant at all → denied at the route.
    expect(res.status).toBe(403);
  });

  it('cross-event denial: an organizer of event B cannot read event A committee', async () => {
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app).get(`/api/v1/committees/${committeeId}`).set(auth(token));
    // Route-level grant is event-scoped and the other organizer is not assigned
    // to event A at all, so the policy denies (403) or the service hides it.
    expect([403, 404]).toContain(res.status);
    expect(res.body.success).toBe(false);
  });

  it('cross-event denial: an organizer of event B cannot manage members here', async () => {
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app)
      .post(`/api/v1/committees/${committeeId}/members`)
      .set(auth(token))
      .send({ userId: ids.outsider });
    expect([403, 404]).toContain(res.status);
  });

  it('cross-event denial: committee lead of A cannot see event B committees', async () => {
    const token = await helpers.token(ids.lead);
    const res = await request(app).get(`/api/v1/events/${ids.eventB}/committees`).set(auth(token));
    // Not assigned to event B → denied or empty depending on grant.
    expect(res.status === 403 || (res.status === 200 && res.body.data.length === 0)).toBe(true);
  });

  it('members list their own committees with their role', async () => {
    const token = await helpers.token(ids.member);
    const res = await request(app).get('/api/v1/committees/me').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.some((c) => c.id === committeeId && c.myRole === 'MEMBER')).toBe(true);
  });

  it('lists tasks for a committee member but not for an outsider', async () => {
    const memberToken = await helpers.token(ids.member);
    const ok = await request(app).get(`/api/v1/committees/${committeeId}/tasks`).set(auth(memberToken));
    expect(ok.status).toBe(200);
    expect(ok.body.data.length).toBeGreaterThanOrEqual(1);

    const outsiderToken = await helpers.token(ids.outsider);
    const denied = await request(app).get(`/api/v1/committees/${committeeId}/tasks`).set(auth(outsiderToken));
    expect([403, 404]).toContain(denied.status);
  });

  it('organizer removes a member, audited', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app).delete(`/api/v1/committees/${committeeId}/members/${ids.member}`).set(auth(token));
    expect(res.status).toBe(204);

    const audit = await prisma.auditLog.findFirst({
      where: {
        action: 'committee.member.remove',
        actorId: ids.organizer,
        beforeSummary: { path: ['committeeId'], equals: committeeId },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit.beforeSummary).toMatchObject({ userId: ids.member });
  });

  it('organizer creates a second committee; members only see their own', async () => {
    const token = await helpers.token(ids.organizer);
    const other = await request(app)
      .post(`/api/v1/events/${ids.eventA}/committees`)
      .set(auth(token))
      .send({ type: 'TRANSPORT' });
    expect(other.status).toBe(201);

    // Lead belongs to the REGISTRATION committee only.
    const leadToken = await helpers.token(ids.lead);
    const list = await request(app).get(`/api/v1/events/${ids.eventA}/committees`).set(auth(leadToken));
    expect(list.status).toBe(200);
    const idsSeen = list.body.data.map((c) => c.id);
    expect(idsSeen).toContain(committeeId);
    expect(idsSeen).not.toContain(other.body.data.id);
  });

  it('a task from another committee is not reachable by a non-manager', async () => {
    // Task belongs to committeeId; otherOrg has no relationship at all.
    const token = await helpers.token(ids.otherOrg);
    const res = await request(app).patch(`/api/v1/tasks/${taskId}`).set(auth(token)).send({ status: 'BLOCKED' });
    expect([403, 404]).toContain(res.status);
  });

  it('rejects an invalid committee type (400)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .post(`/api/v1/events/${ids.eventA}/committees`)
      .set(auth(token))
      .send({ type: 'PARTY' });
    expect(res.status).toBe(400);
  });
});
