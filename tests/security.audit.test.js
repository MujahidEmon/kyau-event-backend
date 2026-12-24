import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { PNG_BYTES } from './helpers/files.js';

// Adversarial security probes (Prompt 23). Each test documents an ATTACK and the
// expected defence. Failures here are real findings.
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app; let prisma; let helpers;
const ids = {};
const EMAILS = {
  superAdmin: 'sec-super@kyau.edu.bd',
  deptAdminA: 'sec-deptadmin-a@kyau.edu.bd',
  deptAdminB: 'sec-deptadmin-b@kyau.edu.bd',
  orgA: 'sec-org-a@kyau.edu.bd',
  scannerA: 'sec-scanner-a@kyau.edu.bd',
  verifierA: 'sec-verifier-a@kyau.edu.bd',
  studentA: 'sec-student-a@kyau.edu.bd',
  studentB: 'sec-student-b@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'SEC Test' } }, select: { id: true } });
  const eids = events.map((e) => e.id);
  if (eids.length) {
    await prisma.attendanceCorrection.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.attendanceRecord.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eids } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eids } } });
  }
  await prisma.mediaAsset.deleteMany({ where: { owner: { email: { startsWith: 'sec-' } } } });
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: 'sec-' } } } });
  // Rows that reference users with RESTRICT must go first.
  await prisma.refreshToken.deleteMany({ where: { user: { email: { startsWith: 'sec-' } } } });
  await prisma.passwordResetToken.deleteMany({ where: { user: { email: { startsWith: 'sec-' } } } });
  await prisma.auditLog.deleteMany({ where: { actor: { email: { startsWith: 'sec-' } } } });
  await prisma.userRole.deleteMany({ where: { user: { email: { startsWith: 'sec-' } } } });
  await prisma.event.deleteMany({ where: { createdBy: { email: { startsWith: 'sec-' } } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'sec-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['SECD1', 'SECD2'] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'sec-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma(); app = createApp();
  helpers = { hashPassword, token: async (u) => {
    const row = await prisma.user.findUnique({ where: { id: u }, select: { tokenVersion: true } });
    return signAccessToken({ userId: u, tokenVersion: row.tokenVersion });
  } };

  await cleanup();
  const dA = await prisma.department.create({ data: { name: 'SEC Dept A', code: 'SECD1' } });
  const dB = await prisma.department.create({ data: { name: 'SEC Dept B', code: 'SECD2' } });
  Object.assign(ids, { dA: dA.id, dB: dB.id });

  const pw = await hashPassword('TestPass123', 10);
  const mk = (email, name, dept, extra = {}) => prisma.user.create({
    data: { email, fullName: name, passwordHash: pw, status: 'ACTIVE', departmentId: dept, ...extra },
  });
  const su = await mk(EMAILS.superAdmin, 'SEC Super', null);
  const daA = await mk(EMAILS.deptAdminA, 'SEC DeptAdmin A', dA.id);
  const daB = await mk(EMAILS.deptAdminB, 'SEC DeptAdmin B', dB.id);
  const orgA = await mk(EMAILS.orgA, 'SEC Org A', dA.id);
  const scA = await mk(EMAILS.scannerA, 'SEC Scanner A', dA.id);
  const verA = await mk(EMAILS.verifierA, 'SEC Verifier A', dA.id);
  const stA = await mk(EMAILS.studentA, 'SEC Student A', dA.id);
  const stB = await mk(EMAILS.studentB, 'SEC Student B', dA.id);
  Object.assign(ids, { su: su.id, daA: daA.id, daB: daB.id, orgA: orgA.id, scA: scA.id, verA: verA.id, stA: stA.id, stB: stB.id });

  const roleId = async (n) => (await prisma.role.findUnique({ where: { name: n } })).id;
  await prisma.userRole.create({ data: { userId: su.id, roleId: await roleId('SUPER_ADMIN') } });
  await prisma.userRole.create({ data: { userId: daA.id, roleId: await roleId('DEPT_ADMIN'), departmentId: dA.id } });
  await prisma.userRole.create({ data: { userId: daB.id, roleId: await roleId('DEPT_ADMIN'), departmentId: dB.id } });
  await prisma.userRole.create({ data: { userId: orgA.id, roleId: await roleId('ORGANIZER'), departmentId: dA.id } });
  for (const u of [scA, verA, stA, stB]) {
    await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });
  }

  ids.cat = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;

  const now = Date.now();
  const mkEvent = (title, deptId, createdById, visibility) => prisma.event.create({ data: {
    title, slug: `${title.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`, description: 'security test',
    categoryId: ids.cat, departmentId: deptId, createdById, status: 'PUBLISHED', visibility,
    venue: 'H', timezone: 'Asia/Dhaka',
    startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
    registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
    capacity: 5, requiresApproval: false,
  } });

  const eA = await mkEvent('SEC Test Event A', dA.id, orgA.id, 'PUBLIC');
  const eB = await mkEvent('SEC Test Event B', dB.id, daB.id, 'PRIVATE');
  Object.assign(ids, { eA: eA.id, eB: eB.id });

  await prisma.eventAssignment.create({ data: { eventId: eA.id, userId: orgA.id, assignmentType: 'ORGANIZER' } });
  await prisma.eventAssignment.create({ data: { eventId: eA.id, userId: scA.id, assignmentType: 'SCANNER' } });
  await prisma.eventAssignment.create({ data: { eventId: eA.id, userId: verA.id, assignmentType: 'PAYMENT_VERIFIER' } });
  await prisma.eventPaymentConfig.create({ data: { eventId: eA.id, isPaid: false, feeAmount: 0 } });
});

afterAll(async () => { if (prisma) { await cleanup(); await prisma.$disconnect(); } });

const auth = (t) => ({ Authorization: `Bearer ${t}` });

suite('Security audit — probes', () => {
  // ---------------------------------------------------------------- AUTH
  it('A1: no token → 401 on every protected surface', async () => {
    const paths = [
      ['get', '/api/v1/auth/me'],
      ['get', '/api/v1/users/me'],
      ['get', '/api/v1/users'],
      ['get', `/api/v1/events/${ids.eA}/registrations`],
      ['get', '/api/v1/notifications'],
      ['get', `/api/v1/events/${ids.eA}/reports/participants.csv`],
      ['post', `/api/v1/events/${ids.eA}/attendance/check-in`],
    ];
    for (const [method, path] of paths) {
      const res = await request(app)[method](path);
      expect(res.status, `${method.toUpperCase()} ${path}`).toBe(401);
    }
  });

  it('A2: alg=none / forged JWT rejected', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: ids.su, tv: 0 })).toString('base64url');
    const forged = `${header}.${payload}.`;

    const res = await request(app).get('/api/v1/users').set({ Authorization: `Bearer ${forged}` });
    expect(res.status).toBe(401);
  });

  it('A3: JWT signed with a wrong secret rejected', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const forged = jwt.sign({ sub: ids.su, tv: 0 }, 'wrong-secret-wrong-secret', {
      issuer: 'kyau-event-api', audience: 'kyau-event-clients',
    });
    const res = await request(app).get('/api/v1/users').set({ Authorization: `Bearer ${forged}` });
    expect(res.status).toBe(401);
  });

  it('A4: access token of a deactivated user is rejected', async () => {
    const tok = await helpers.token(ids.stB);
    await prisma.user.update({ where: { id: ids.stB }, data: { status: 'INACTIVE' } });
    const res = await request(app).get('/api/v1/users/me').set(auth(tok));
    expect(res.status).toBe(401);
    await prisma.user.update({ where: { id: ids.stB }, data: { status: 'ACTIVE' } });
  });

  it('A5: stale tokenVersion (after password change) is rejected', async () => {
    const tok = await helpers.token(ids.stB);
    await prisma.user.update({ where: { id: ids.stB }, data: { tokenVersion: { increment: 1 } } });
    const res = await request(app).get('/api/v1/users/me').set(auth(tok));
    expect(res.status).toBe(401);
  });

  // ------------------------------------------------------- IDOR / SCOPE
  it('I1: dept admin of A cannot read dept B users (404)', async () => {
    const tok = await helpers.token(ids.daA);
    const res = await request(app).get(`/api/v1/users/${ids.daB}`).set(auth(tok));
    expect([403, 404]).toContain(res.status);
  });

  it('I2: dept admin of A cannot read dept B event (404)', async () => {
    const tok = await helpers.token(ids.daA);
    const res = await request(app).get(`/api/v1/events/${ids.eB}`).set(auth(tok));
    expect([403, 404]).toContain(res.status);
  });

  it('I3: organizer of A cannot read/manage event B registrations (404)', async () => {
    const tok = await helpers.token(ids.orgA);
    const list = await request(app).get(`/api/v1/events/${ids.eB}/registrations`).set(auth(tok));
    expect([403, 404]).toContain(list.status);
  });

  it('I4: student cannot read another student\'s registration (404)', async () => {
    const stTok = await helpers.token(ids.stA);
    const reg = await request(app).post(`/api/v1/events/${ids.eA}/registrations`).set(auth(stTok)).send({});
    expect(reg.status).toBe(201);

    const otherTok = await helpers.token(ids.stB);
    const res = await request(app).get(`/api/v1/registrations/${reg.body.data.id}`).set(auth(otherTok));
    expect(res.status).toBe(404);
  });

  it('I5: student cannot read another student\'s ticket (404)', async () => {
    const stTok = await helpers.token(ids.stA);
    const mine = await request(app).get('/api/v1/registrations/me').set(auth(stTok));
    const confirmed = mine.body.data.find((r) => r.status === 'CONFIRMED');
    expect(confirmed).toBeTruthy();

    const otherTok = await helpers.token(ids.stB);
    const res = await request(app).get(`/api/v1/registrations/${confirmed.id}/ticket`).set(auth(otherTok));
    expect(res.status).toBe(404);
  });

  it('I6: IDOR by guessing an arbitrary uuid yields 404, not data', async () => {
    const tok = await helpers.token(ids.stA);
    const randomId = '11111111-2222-4333-8444-555555555555';
    const reg = await request(app).get(`/api/v1/registrations/${randomId}`).set(auth(tok));
    const sub = await request(app).get(`/api/v1/payment-submissions/${randomId}`).set(auth(tok));
    expect(reg.status).toBe(404);
    expect(sub.status).toBe(404);
  });

  // ------------------------------------------------------ ESCALATION
  it('E1: dept admin cannot assign roles (403)', async () => {
    const tok = await helpers.token(ids.daA);
    const role = await prisma.role.findUnique({ where: { name: 'ORGANIZER' } });
    const res = await request(app).post(`/api/v1/users/${ids.stA}/roles`).set(auth(tok)).send({ roleId: role.id });
    expect(res.status).toBe(403);
  });

  it('E2: dept admin cannot provision users (403)', async () => {
    const tok = await helpers.token(ids.daA);
    const res = await request(app).post('/api/v1/users').set(auth(tok))
      .send({ fullName: 'X Y', email: `esc-${Date.now()}@kyau.edu.bd` });
    expect(res.status).toBe(403);
  });

  it('E3: mass-assignment of status/role/passwordHash rejected (400)', async () => {
    const tok = await helpers.token(ids.stA);
    for (const body of [
      { status: 'ACTIVE' },
      { passwordHash: 'x' },
      { tokenVersion: 99 },
      { roles: ['SUPER_ADMIN'] },
    ]) {
      const res = await request(app).patch('/api/v1/users/me').set(auth(tok)).send({ fullName: 'Ok Name', ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('E4: a student cannot self-assign a role via any user endpoint', async () => {
    const tok = await helpers.token(ids.stA);
    const role = await prisma.role.findUnique({ where: { name: 'SUPER_ADMIN' } });
    const res = await request(app).post(`/api/v1/users/${ids.stA}/roles`).set(auth(tok)).send({ roleId: role.id });
    expect([403, 404]).toContain(res.status);
  });

  // -------------------------------------------------- PAYMENT / PROOF
  it('P1: a non-verifier cannot verify a payment (403)', async () => {
    const stTok = await helpers.token(ids.stA);
    const reg = await request(app).get('/api/v1/registrations/me').set(auth(stTok));
    const someReg = reg.body.data[0];
    const res = await request(app).post(`/api/v1/payment-submissions/${'11111111-2222-4333-8444-555555555555'}/verify`)
      .set(auth(stTok)).send({});
    expect([403, 404]).toContain(res.status);
    expect(someReg).toBeTruthy();
  });

  it('P2: dept admin (not assigned verifier) cannot verify (403)', async () => {
    const tok = await helpers.token(ids.daA);
    const res = await request(app).post('/api/v1/payment-submissions/11111111-2222-4333-8444-555555555555/verify')
      .set(auth(tok)).send({});
    expect([403, 404]).toContain(res.status);
  });

  it('P3: unauthenticated cannot read a proof endpoint (401)', async () => {
    const res = await request(app).get('/api/v1/payment-submissions/11111111-2222-4333-8444-555555555555/proof');
    expect(res.status).toBe(401);
  });

  // ------------------------------------------------- UPLOAD / MEDIA
  it('U1: unsafe file type rejected (400) and oversized rejected (400)', async () => {
    const tok = await helpers.token(ids.stA);
    const exe = await request(app).post('/api/v1/media/uploads').set(auth(tok))
      .field('purpose', 'PAYMENT_PROOF').attach('file', Buffer.from('MZ'), { filename: 'x.exe', contentType: 'application/octet-stream' });
    expect(exe.status).toBe(400);

    const big = await request(app).post('/api/v1/media/uploads').set(auth(tok))
      .field('purpose', 'PAYMENT_PROOF').attach('file', Buffer.alloc(6 * 1024 * 1024, 1), { filename: 'big.png', contentType: 'image/png' });
    expect(big.status).toBe(400);
  });

  it('U2: a spoofed extension with an image mime is rejected (400)', async () => {
    const tok = await helpers.token(ids.stA);
    const res = await request(app).post('/api/v1/media/uploads').set(auth(tok))
      .field('purpose', 'PAYMENT_PROOF').attach('file', Buffer.from('MZ'), { filename: 'payload.exe', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });

  it('U3: another user cannot read my uploaded media (403/404)', async () => {
    const tokA = await helpers.token(ids.stA);
    const up = await request(app).post('/api/v1/media/uploads').set(auth(tokA))
      .field('purpose', 'OTHER').attach('file', PNG_BYTES, { filename: 'a.png', contentType: 'image/png' });
    expect(up.status).toBe(201);

    const tokB = await helpers.token(ids.stB);
    const res = await request(app).get(`/api/v1/media/${up.body.data.id}`).set(auth(tokB));
    expect([403, 404]).toContain(res.status);
  });

  // ---------------------------------------------------- RESPONSE LEAKS
  it('L1: no endpoint leaks passwordHash, tokenVersion, or raw tokens', async () => {
    const suTok = await helpers.token(ids.su);
    const paths = [
      '/api/v1/users',
      `/api/v1/users/${ids.stA}`,
      '/api/v1/users/me',
      `/api/v1/events/${ids.eA}`,
      `/api/v1/events/${ids.eA}/registrations`,
      '/api/v1/notifications',
    ];
    for (const p of paths) {
      const res = await request(app).get(p).set(auth(suTok));
      const body = JSON.stringify(res.body);
      expect(body, p).not.toContain('passwordHash');
      expect(body, p).not.toContain('tokenVersion');
      expect(body, p).not.toContain('tokenHash');
    }
  });

  it('L2: /auth/me never returns the refresh token hash', async () => {
    const tok = await helpers.token(ids.stA);
    const res = await request(app).get('/api/v1/auth/me').set(auth(tok));
    expect(JSON.stringify(res.body)).not.toContain('tokenHash');
  });

  it('L3: production error responses contain no stack trace', async () => {
    // NODE_ENV is 'test' here; the handler only echoes stacks in development.
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.body.stack).toBeUndefined();
  });

  // ------------------------------------------------------- QR TOKENS
  it('Q1: QR payload is opaque and reveals no PII', async () => {
    const stTok = await helpers.token(ids.stA);
    const mine = await request(app).get('/api/v1/registrations/me').set(auth(stTok));
    const confirmed = mine.body.data.find((r) => r.status === 'CONFIRMED');
    const res = await request(app).get(`/api/v1/registrations/${confirmed.id}/ticket`).set(auth(stTok));

    const payload = res.body.data.qrPayload;
    expect(payload).toMatch(
      /^t1\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\d+\.[A-Za-z0-9_-]{43}$/i,
    );
    expect(payload).not.toContain('@');
    expect(JSON.stringify(res.body)).not.toContain(EMAILS.studentA);
    expect(JSON.stringify(res.body)).not.toContain('tokenHash');
  });

  // ------------------------------------------------- CORS / HEADERS
  it('S1: security headers present (helmet)', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('S2: CSV export sets nosniff and an attachment disposition', async () => {
    const tok = await helpers.token(ids.orgA);
    const res = await request(app).get(`/api/v1/events/${ids.eA}/reports/participants.csv`).set(auth(tok));
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain('attachment');
  });
});
