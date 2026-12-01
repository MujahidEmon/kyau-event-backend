import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

/**
 * Response-shape consistency across the three identity endpoints.
 *
 * Regression: POST /auth/login used to return `department: null` for a user who
 * did have a department, because the query did not include the relation while
 * GET /auth/me and GET /users/me did. Clients caching the login payload would
 * then disagree with a later /auth/me call.
 */
const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
const EMAIL = 'shape-check@kyau.edu.bd';
const PASSWORD = 'ShapeCheck123';
let ids = {};

async function cleanup() {
  const user = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (user) {
    await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
    await prisma.userRole.deleteMany({ where: { userId: user.id } });
    await prisma.auditLog.deleteMany({ where: { actorId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.department.deleteMany({ where: { code: 'SHPC1' } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'shape-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma();
  app = createApp();

  await cleanup();
  const dept = await prisma.department.create({ data: { name: 'Shape Dept', code: 'SHPC1' } });
  const user = await prisma.user.create({
    data: { email: EMAIL, fullName: 'Shape Check', passwordHash: await hashPassword(PASSWORD, 10), status: 'ACTIVE', departmentId: dept.id },
  });
  const role = await prisma.role.findUnique({ where: { name: 'STUDENT' } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  ids = { dept: dept.id, user: user.id };
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

suite('Identity response shape consistency', () => {
  it('login, /auth/me and /users/me agree on the department', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: EMAIL, password: PASSWORD });
    expect(login.status).toBe(200);

    const token = login.body.data.accessToken;
    const me = await request(app).get('/api/v1/auth/me').set({ Authorization: `Bearer ${token}` });
    const usersMe = await request(app).get('/api/v1/users/me').set({ Authorization: `Bearer ${token}` });

    // All three must report the same department, not null in one and populated
    // in the others.
    expect(login.body.data.user.department).toEqual({ id: ids.dept, name: 'Shape Dept', code: 'SHPC1' });
    expect(me.body.data.department).toEqual(login.body.data.user.department);
    expect(usersMe.body.data.department).toEqual(login.body.data.user.department);
  });

  it('none of the identity endpoints leak secrets', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: EMAIL, password: PASSWORD });
    const token = login.body.data.accessToken;
    const responses = [
      login,
      await request(app).get('/api/v1/auth/me').set({ Authorization: `Bearer ${token}` }),
      await request(app).get('/api/v1/users/me').set({ Authorization: `Bearer ${token}` }),
    ];
    for (const res of responses) {
      const body = JSON.stringify(res.body);
      expect(body).not.toContain('passwordHash');
      expect(body).not.toContain('tokenVersion');
      expect(body).not.toContain('tokenHash');
    }
  });
});
