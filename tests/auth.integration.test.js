import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

// This suite exercises the full stack against a REAL PostgreSQL database.
// It is skipped when TEST_DATABASE_URL/DATABASE_URL is not configured.
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

const app = createApp();

const STUDENT = {
  email: 'auth-student@kyau.edu.bd',
  password: 'CorrectHorse1',
  fullName: 'Auth Student',
};

async function seedUser(prisma) {
  const { hashPassword } = await import('../src/utils/password.js');
  const passwordHash = await hashPassword(STUDENT.password, 10);
  await prisma.user.deleteMany({ where: { email: STUDENT.email } });
  return prisma.user.create({
    data: {
      fullName: STUDENT.fullName,
      email: STUDENT.email,
      passwordHash,
      status: 'ACTIVE',
    },
  });
}

/** Move a rotation outside the short retry window. */
async function ageRotation(refreshToken) {
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashToken } = await import('../src/utils/crypto.js');
  await getPrisma().refreshToken.updateMany({
    where: { tokenHash: hashToken(refreshToken) },
    data: { revokedAt: new Date(Date.now() - 5 * 60_000) },
  });
}

suite('Auth integration (real DB)', () => {
  let prisma;
  let userId;

  beforeAll(async () => {
    process.env.JWT_ACCESS_SECRET ||= 'test-access-secret-0123456789';
    const mod = await import('../src/config/prisma.js');
    prisma = mod.getPrisma();
    const user = await seedUser(prisma);
    userId = user.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: STUDENT.email } });
      await prisma.$disconnect();
    }
  });

  it('logs in with valid credentials and returns tokens (no hash)', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });

    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeTypeOf('string');
    expect(res.body.data.refreshToken).toBeTypeOf('string');
    expect(res.body.data.user.email).toBe(STUDENT.email);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('$2a$');
  });

  it('rejects a wrong password with a generic 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: 'WrongPassword1' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('unauthenticated');
    expect(res.body.message).toBe('Invalid credentials');
  });

  it('rejects an unknown user with the same generic 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@kyau.edu.bd', password: 'Whatever123' });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Invalid credentials');
  });

  it('rejects invalid input with 400 (validation)', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('requires exactly one identifier', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, studentId: 'S123', password: STUDENT.password });
    expect(res.status).toBe(400);
  });

  it('authenticates /auth/me with a valid access token', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const { accessToken } = login.body.data;

    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(userId);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('rejects /auth/me without a token', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('unauthenticated');
  });

  it('rejects a malformed/garbage bearer token', async () => {
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer not.a.jwt');
    expect(res.status).toBe(401);
  });

  it('rejects an expired access token', async () => {
    const { signAccessToken } = await import('../src/modules/auth/token.service.js');
    const user = await prisma.user.findUnique({ where: { id: userId } });
    const expired = signAccessToken({ userId, tokenVersion: user.tokenVersion }, { expiresIn: '-1s' });
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it('rotates refresh tokens and invalidates the old one', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const first = login.body.data.refreshToken;

    const refreshed = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.refreshToken).not.toBe(first);
    expect(refreshed.body.data.accessToken).toBeTypeOf('string');

    await ageRotation(first);
    // Reusing the old (rotated) token must fail as reuse.
    const reuse = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(reuse.status).toBe(409);
    expect(reuse.body.code).toBe('refresh_token_reused');
  });

  it('forgives an immediate retry of a rotated token without ending the session', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const first = login.body.data.refreshToken;
    const second = (await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first })).body.data.refreshToken;

    // The first response was lost, so the client asks again with the old token.
    const retry = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(retry.status).toBe(200);
    for (const refreshToken of [second, retry.body.data.refreshToken]) {
      expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken })).status).toBe(200);
    }
  });

  it('does not forgive a rotated token after logout', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const first = login.body.data.refreshToken;
    const { accessToken, refreshToken } = (await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first })).body.data;
    await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${accessToken}`).send({ refreshToken });
    const res = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(res.status).toBe(409);
  });

  it('revokes the whole family when a reused token is presented', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const first = login.body.data.refreshToken;

    const r1 = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });
    const second = r1.body.data.refreshToken;

    await ageRotation(first);
    // Present the already-rotated token → reuse detected, family revoked.
    await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first });

    // The legitimately rotated token must now also be revoked.
    const after = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: second });
    expect(after.status).toBe(409);
  });

  it('logs out and invalidates the refresh token', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const { accessToken, refreshToken } = login.body.data;

    const out = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });
    expect(out.status).toBe(204);

    const after = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(after.status).toBe(409);
  });

  it('changes password, then rejects the old one and revokes access tokens', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const { accessToken } = login.body.data;

    const NEW_PASSWORD = 'BrandNewPass9';
    const change = await request(app)
      .post('/api/v1/auth/password/change')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: STUDENT.password, newPassword: NEW_PASSWORD });
    expect(change.status).toBe(204);

    // Old access token is now invalid (token_version bumped).
    const stale = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`);
    expect(stale.status).toBe(401);

    // Old password no longer works.
    const oldLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    expect(oldLogin.status).toBe(401);

    // New password works.
    const newLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: NEW_PASSWORD });
    expect(newLogin.status).toBe(200);

    // Restore password for any later runs.
    const restore = await request(app)
      .post('/api/v1/auth/password/change')
      .set('Authorization', `Bearer ${newLogin.body.data.accessToken}`)
      .send({ currentPassword: NEW_PASSWORD, newPassword: STUDENT.password });
    expect(restore.status).toBe(204);
  });

  it('rejects password change with a wrong current password (400, no change)', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: STUDENT.email, password: STUDENT.password });
    const res = await request(app)
      .post('/api/v1/auth/password/change')
      .set('Authorization', `Bearer ${login.body.data.accessToken}`)
      .send({ currentPassword: 'TotallyWrong1', newPassword: 'AnotherNew1' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('does not expose password reset (501 until an email provider exists)', async () => {
    const res = await request(app).post('/api/v1/auth/password/forgot').send({ email: STUDENT.email });
    expect(res.status).toBe(501);
    expect(res.body.code).toBe('feature_unavailable');
  });
});
