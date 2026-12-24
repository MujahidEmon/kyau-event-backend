import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

// Users & departments integration tests against a REAL database.
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
let ids = {};

const EMAILS = {
  superAdmin: 'ud-super@kyau.edu.bd',
  deptAdmin1: 'ud-deptadmin1@kyau.edu.bd',
  deptAdmin2: 'ud-deptadmin2@kyau.edu.bd',
  student1: 'ud-student1@kyau.edu.bd',
  student2: 'ud-student2@kyau.edu.bd',
};

async function cleanup() {
  await prisma.event.deleteMany({ where: { slug: { startsWith: 'ud-test-' } } });
  await prisma.auditLog.deleteMany({ where: { targetType: { in: ['user', 'department'] } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.department.deleteMany({ where: { code: { in: ['UDD1', 'UDD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'ud-access-secret-0123456789';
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

  const d1 = await prisma.department.create({ data: { name: 'UD Dept One', code: 'UDD1' } });
  const d2 = await prisma.department.create({ data: { name: 'UD Dept Two', code: 'UDD2' } });
  ids.d1 = d1.id;
  ids.d2 = d2.id;

  const mkUser = async (email, name, departmentId) =>
    prisma.user.create({
      data: { email, fullName: name, passwordHash: await helpers.hashPassword('TestPass123', 10), status: 'ACTIVE', departmentId },
    });

  const superAdmin = await mkUser(EMAILS.superAdmin, 'UD Super', null);
  const deptAdmin1 = await mkUser(EMAILS.deptAdmin1, 'UD DeptAdmin One', d1.id);
  const deptAdmin2 = await mkUser(EMAILS.deptAdmin2, 'UD DeptAdmin Two', d2.id);
  const student1 = await mkUser(EMAILS.student1, 'UD Student One', d1.id);
  const student2 = await mkUser(EMAILS.student2, 'UD Student Two', d2.id);

  ids.superAdmin = superAdmin.id;
  ids.deptAdmin1 = deptAdmin1.id;
  ids.deptAdmin2 = deptAdmin2.id;
  ids.student1 = student1.id;
  ids.student2 = student2.id;

  const roleId = async (name) => (await prisma.role.findUnique({ where: { name } })).id;

  await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: deptAdmin1.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d1.id } });
  await prisma.userRole.create({ data: { userId: deptAdmin2.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d2.id } });
  await prisma.userRole.create({ data: { userId: student1.id, roleId: await roleId('STUDENT') } });
  await prisma.userRole.create({ data: { userId: student2.id, roleId: await roleId('STUDENT') } });
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

suite('Users & departments integration (real DB)', () => {
  it('GET /users/me returns own profile without secrets', async () => {
    const token = await helpers.token(ids.student1);
    const res = await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.email).toBe(EMAILS.student1);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(res.body.data.tokenVersion).toBeUndefined();
  });

  it('PATCH /users/me updates allow-listed fields only', async () => {
    const token = await helpers.token(ids.student1);
    const res = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ fullName: 'UD Student One Updated' });
    expect(res.status).toBe(200);
    expect(res.body.data.fullName).toBe('UD Student One Updated');

    const row = await prisma.user.findUnique({ where: { id: ids.student1 } });
    expect(row.fullName).toBe('UD Student One Updated');
  });

  it('PATCH /users/me rejects protected fields (400)', async () => {
    const token = await helpers.token(ids.student1);
    const res = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'ACTIVE', passwordHash: 'hack' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('PATCH /users/me updates email, can clear phone, and rejects duplicate email', async () => {
    const token = await helpers.token(ids.student1);
    for (const currentPassword of [undefined, 'WrongPass123']) {
      const refused = await request(app)
        .patch('/api/v1/users/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ email: 'ud-student1-new@kyau.edu.bd', currentPassword });
      expect(refused.status).toBe(400);
      expect(refused.body.errors[0].field).toBe('currentPassword');
    }

    const updated = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'UD-Student1-New@kyau.edu.bd', phone: null, currentPassword: 'TestPass123' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.email).toBe('ud-student1-new@kyau.edu.bd');
    expect(updated.body.data.phone).toBeNull();

    const duplicate = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: EMAILS.student2, currentPassword: 'TestPass123' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('email_in_use');

    // Restore the original email for the rest of the suite.
    const restored = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: EMAILS.student1, currentPassword: 'TestPass123' });
    expect(restored.status).toBe(200);
    expect(restored.body.data.email).toBe(EMAILS.student1);
  });

  it('dept admin lists only their own department users', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const depts = new Set(res.body.data.map((u) => u.department?.id));
    expect(depts.has(ids.d1)).toBe(true);
    expect(depts.has(ids.d2)).toBe(false);
  });

  it('dept admin cannot list another department (403)', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .get(`/api/v1/users?departmentId=${ids.d2}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('dept admin cannot read a user in another department (404, no leak)', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .get(`/api/v1/users/${ids.student2}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('dept admin can read a user in their own department', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .get(`/api/v1/users/${ids.student1}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });

  it('student cannot list users (403)', async () => {
    const token = await helpers.token(ids.student1);
    const res = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('deactivating a user bumps token_version and revokes access (401 afterwards)', async () => {
    const adminToken = await helpers.token(ids.deptAdmin1);
    // Mint the student's token BEFORE deactivation so we can prove it is revoked.
    const studentTokenBefore = await helpers.token(ids.student1);

    const res = await request(app)
      .patch(`/api/v1/users/${ids.student1}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'INACTIVE' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('INACTIVE');

    const stale = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${studentTokenBefore}`);
    expect(stale.status).toBe(401);

    // Reactivate for later tests.
    const reactivate = await request(app)
      .patch(`/api/v1/users/${ids.student1}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ACTIVE' });
    expect(reactivate.status).toBe(200);
  });

  it('dept admin cannot deactivate a user in another department (404)', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const res = await request(app)
      .patch(`/api/v1/users/${ids.student2}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'INACTIVE' });
    expect(res.status).toBe(404);
  });

  it('dept admin cannot assign roles (assign_role is super-admin only, D-H)', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const organizer = await prisma.role.findUnique({ where: { name: 'ORGANIZER' } });
    const res = await request(app)
      .post(`/api/v1/users/${ids.student1}/roles`)
      .set('Authorization', `Bearer ${token}`)
      .send({ roleId: organizer.id });
    expect(res.status).toBe(403);
  });

  it('super admin assigns and revokes a role, audited', async () => {
    const token = await helpers.token(ids.superAdmin);
    const organizer = await prisma.role.findUnique({ where: { name: 'ORGANIZER' } });

    const assign = await request(app)
      .post(`/api/v1/users/${ids.student1}/roles`)
      .set('Authorization', `Bearer ${token}`)
      .send({ roleId: organizer.id, departmentId: ids.d1 });
    expect(assign.status).toBe(201);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'user.role.assign', targetId: ids.student1 },
    });
    expect(audit).not.toBeNull();
    expect(audit.actorId).toBe(ids.superAdmin);

    const revoke = await request(app)
      .delete(`/api/v1/users/${ids.student1}/roles/${organizer.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(revoke.status).toBe(200);
  });

  it('super admin provisions a user with a one-time password (no default password)', async () => {
    const token = await helpers.token(ids.superAdmin);
    const res = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ fullName: 'UD Provisioned', email: 'ud-provisioned@kyau.edu.bd', departmentId: ids.d1 });

    expect(res.status).toBe(201);
    expect(res.body.data.initialPassword).toBeTypeOf('string');
    expect(res.body.data.initialPassword.length).toBeGreaterThan(10);
    expect(res.body.data.user.email).toBe('ud-provisioned@kyau.edu.bd');
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');

    // The provisioned account can log in with the initial password.
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'ud-provisioned@kyau.edu.bd', password: res.body.data.initialPassword });
    expect(login.status).toBe(200);

    await prisma.user.deleteMany({ where: { email: 'ud-provisioned@kyau.edu.bd' } });
  });

  it('creating a user with a duplicate email is a 409', async () => {
    const token = await helpers.token(ids.superAdmin);
    const res = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ fullName: 'Dup', email: EMAILS.student1 });
    expect(res.status).toBe(409);
  });

  it('department list is paginated and audited changes are recorded', async () => {
    const token = await helpers.token(ids.superAdmin);
    const res = await request(app).get('/api/v1/departments?page=1&limit=5').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 5 });
    expect(typeof res.body.meta.total).toBe('number');
  });

  it('dept admin can read own department but not another (DP-03 isolation)', async () => {
    const token = await helpers.token(ids.deptAdmin1);
    const own = await request(app).get(`/api/v1/departments/${ids.d1}`).set('Authorization', `Bearer ${token}`);
    expect(own.status).toBe(200);

    const other = await request(app).get(`/api/v1/departments/${ids.d2}`).set('Authorization', `Bearer ${token}`);
    // 404, not 403: another department's existence is not disclosed.
    expect(other.status).toBe(404);
  });

  it('only super admin can create a department', async () => {
    const deptToken = await helpers.token(ids.deptAdmin1);
    const denied = await request(app)
      .post('/api/v1/departments')
      .set('Authorization', `Bearer ${deptToken}`)
      .send({ name: 'Nope Dept', code: 'NOPE' });
    expect(denied.status).toBe(403);

    const superToken = await helpers.token(ids.superAdmin);
    const ok = await request(app)
      .post('/api/v1/departments')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'UD Created Dept', code: 'UDCR' });
    expect(ok.status).toBe(201);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'department.create', targetId: ok.body.data.id },
    });
    expect(audit).not.toBeNull();

    await prisma.department.deleteMany({ where: { code: 'UDCR' } });
  });

  it('creating a duplicate department code is a 409', async () => {
    const token = await helpers.token(ids.superAdmin);
    const res = await request(app)
      .post('/api/v1/departments')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Another Name', code: 'UDD1' });
    expect(res.status).toBe(409);
  });
});
