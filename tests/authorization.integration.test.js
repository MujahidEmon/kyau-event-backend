import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

// Full-stack authorization tests against a REAL database: authenticate →
// resolvePrincipal → policy, exercising department and event-assignment scope.
const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'authz-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { authenticate } = await import('../src/middlewares/authenticate.js');
  const { policy } = await import('../src/middlewares/access-policy.js');
  const { errorHandler } = await import('../src/middlewares/error-handler.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  prisma = getPrisma();

  // Minimal routes exercising the policy middleware. These are test-only routes;
  // real endpoints arrive with their modules.
  app = express();
  app.use(express.json());
  const route = (path, perm, scope) =>
    app.get(path, authenticate(), policy(perm, { scope }), (_req, res) => res.json({ ok: true }));

  route('/dept/:departmentId/registrations', 'registration:approve', 'department');
  route('/events/:eventId/registrations', 'registration:approve', 'event');
  route('/events/:eventId/payments/verify', 'payment:verify', 'event');
  route('/events/:eventId/attendance/checkin', 'attendance:checkin', 'event');
  route('/users', 'user:read_any', 'global');
  app.use(errorHandler);

  const token = async (userId) => {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
    return signAccessToken({ userId, tokenVersion: u.tokenVersion });
  };
  helpers = { token, hashPassword };
});

afterAll(async () => {
  if (prisma) {
    // Delete in FK-safe order: events (created_by RESTRICT) before users.
    await prisma.event.deleteMany({ where: { slug: { startsWith: 'authz-test-' } } });
    await prisma.user.deleteMany({
      where: { email: { in: [EMAILS.student, EMAILS.deptAdmin, EMAILS.organizer, EMAILS.scanner] } },
    });
    await prisma.department.deleteMany({ where: { code: { in: ['AZD1', 'AZD2'] } } });
    await prisma.$disconnect();
  }
});

const EMAILS = {
  student: 'authz-student@kyau.edu.bd',
  deptAdmin: 'authz-deptadmin@kyau.edu.bd',
  organizer: 'authz-organizer@kyau.edu.bd',
  scanner: 'authz-scanner@kyau.edu.bd',
};

let ids = {};

async function mkUser(email, fullName, departmentId) {
  const passwordHash = await helpers.hashPassword('TestPass123', 10);
  return prisma.user.create({
    data: { email, fullName, passwordHash, status: 'ACTIVE', departmentId },
  });
}

async function mkEvent(slug, departmentId, createdById) {
  const now = Date.now();
  return prisma.event.create({
    data: {
      title: `Authz ${slug}`,
      slug,
      description: 'authz test event',
      categoryId: ids.categoryId,
      departmentId,
      createdById,
      startAt: new Date(now + 7 * 864e5),
      endAt: new Date(now + 7 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5),
      registrationCloseAt: new Date(now + 5 * 864e5),
      capacity: 100,
      requiresApproval: true,
      status: 'PUBLISHED',
    },
  });
}

suite('Authorization integration (real DB)', () => {
  beforeAll(async () => {
    if (!ids.categoryId) {
      const cat = await prisma.eventCategory.findFirst({ where: { slug: 'seminar' } });
      ids.categoryId = cat.id;
    }

    // FK-safe cleanup: events (created_by RESTRICT) reference users.
    await prisma.event.deleteMany({ where: { slug: { startsWith: 'authz-test-' } } });
    await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
    await prisma.department.deleteMany({ where: { code: { in: ['AZD1', 'AZD2'] } } });

    const d1 = await prisma.department.create({ data: { name: 'Authz Dept One', code: 'AZD1' } });
    const d2 = await prisma.department.create({ data: { name: 'Authz Dept Two', code: 'AZD2' } });
    ids.d1 = d1.id;
    ids.d2 = d2.id;

    const student = await mkUser(EMAILS.student, 'Authz Student', d1.id);
    const deptAdmin = await mkUser(EMAILS.deptAdmin, 'Authz DeptAdmin', d1.id);
    const organizer = await mkUser(EMAILS.organizer, 'Authz Organizer', d1.id);
    const scanner = await mkUser(EMAILS.scanner, 'Authz Scanner', d1.id);
    ids.student = student.id;
    ids.deptAdmin = deptAdmin.id;
    ids.organizer = organizer.id;
    ids.scanner = scanner.id;

    const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;

    await prisma.userRole.create({ data: { userId: deptAdmin.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
    await prisma.userRole.create({ data: { userId: organizer.id, roleId: await roleId('ORGANIZER'), departmentId: d1.id } });
    await prisma.userRole.create({ data: { userId: student.id, roleId: await roleId('STUDENT') } });
    await prisma.userRole.create({ data: { userId: scanner.id, roleId: await roleId('VOLUNTEER') } });

    // Two events in department 1 and one in department 2.
    const e1 = await mkEvent('authz-test-event-1', d1.id, organizer.id);
    const e2 = await mkEvent('authz-test-event-2', d1.id, organizer.id);
    const e3 = await mkEvent('authz-test-event-3', d2.id, organizer.id);
    ids.e1 = e1.id;
    ids.e2 = e2.id;
    ids.e3 = e3.id;

    // Organizer is assigned to event 1 only.
    await prisma.eventAssignment.create({
      data: { eventId: e1.id, userId: organizer.id, assignmentType: 'ORGANIZER' },
    });
    // Scanner is assigned to event 2 only.
    await prisma.eventAssignment.create({
      data: { eventId: e2.id, userId: scanner.id, assignmentType: 'SCANNER' },
    });

    // Mount the real API router for /auth/me (test routes remain above it).
    const { apiRouter } = await import('../src/routes/index.js');
    const { errorHandler: eh } = await import('../src/middlewares/error-handler.js');
    app.use('/api/v1', apiRouter);
    app.use(eh);
  });

  it('DEPARTMENT scope: dept admin approves registrations in own dept (ALLOW)', async () => {
    const token = await helpers.token(ids.deptAdmin);
    const res = await request(app)
      .get(`/dept/${ids.d1}/registrations`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  it('DEPARTMENT scope: dept admin denied in another dept (DENY)', async () => {
    const token = await helpers.token(ids.deptAdmin);
    const res = await request(app)
      .get(`/dept/${ids.d2}/registrations`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
  });

  it('EVENT scope: organizer manages event 1 (ALLOW)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .get(`/events/${ids.e1}/registrations`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  it('EVENT scope: organizer denied on unassigned event 2 (DENY)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .get(`/events/${ids.e2}/registrations`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('EVENT scope: organizer (not a verifier) denied payment verification (DENY)', async () => {
    const token = await helpers.token(ids.organizer);
    const res = await request(app)
      .get(`/events/${ids.e1}/payments/verify`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('ASSIGNMENT scope: scanner checks in on assigned event 2 (ALLOW)', async () => {
    const token = await helpers.token(ids.scanner);
    const res = await request(app)
      .get(`/events/${ids.e2}/attendance/checkin`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  it('ASSIGNMENT scope: scanner denied on unassigned event 1 (DENY)', async () => {
    const token = await helpers.token(ids.scanner);
    const res = await request(app)
      .get(`/events/${ids.e1}/attendance/checkin`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('DEPARTMENT admin is NOT a payment verifier by default (D-F, DENY)', async () => {
    const token = await helpers.token(ids.deptAdmin);
    const res = await request(app)
      .get(`/events/${ids.e1}/payments/verify`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('GLOBAL: student denied global user listing (DENY)', async () => {
    const token = await helpers.token(ids.student);
    const res = await request(app).get('/users').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('unauthenticated request is rejected (401)', async () => {
    const res = await request(app).get(`/events/${ids.e1}/registrations`);
    expect(res.status).toBe(401);
  });

  it('/auth/me returns effective permission keys', async () => {
    const token = await helpers.token(ids.deptAdmin);
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.permissions)).toBe(true);
    expect(res.body.data.permissions).toContain('registration:approve');
    expect(res.body.data.permissions).not.toContain('payment:verify');
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });
});
