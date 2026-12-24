import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { PNG_BYTES } from './helpers/files.js';

// Deeper adversarial probes targeting the gaps found by code inspection.
const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app; let prisma; let helpers;
const ids = {};
const E = {
  daA: 'sk-da@kyau.edu.bd', orgA: 'sk-org@kyau.edu.bd', verA: 'sk-ver@kyau.edu.bd',
  stA: 'sk-sta@kyau.edu.bd', stB: 'sk-stb@kyau.edu.bd', scA: 'sk-sc@kyau.edu.bd',
};

async function cleanup() {
  const events = await prisma.event.findMany({ where: { title: { startsWith: 'SK Test' } }, select: { id: true } });
  const eids = events.map((e) => e.id);
  if (eids.length) {
    await prisma.attendanceRecord.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.paymentReview.deleteMany({ where: { submission: { registration: { eventId: { in: eids } } } } });
    await prisma.paymentSubmission.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registrationStatusHistory.deleteMany({ where: { registration: { eventId: { in: eids } } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventAssignment.deleteMany({ where: { eventId: { in: eids } } });
    await prisma.eventPaymentConfig.deleteMany({ where: { eventId: { in: eids } } });
  }
  await prisma.mediaAsset.deleteMany({ where: { owner: { email: { startsWith: 'sk-' } } } });
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: 'sk-' } } } });
  // Rows referencing users with RESTRICT must go first.
  await prisma.refreshToken.deleteMany({ where: { user: { email: { startsWith: 'sk-' } } } });
  await prisma.passwordResetToken.deleteMany({ where: { user: { email: { startsWith: 'sk-' } } } });
  await prisma.auditLog.deleteMany({ where: { actor: { email: { startsWith: 'sk-' } } } });
  await prisma.userRole.deleteMany({ where: { user: { email: { startsWith: 'sk-' } } } });
  await prisma.event.deleteMany({ where: { createdBy: { email: { startsWith: 'sk-' } } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'sk-' } } });
  await prisma.department.deleteMany({ where: { code: { startsWith: 'SKD' } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'sk-access-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma(); app = createApp();
  helpers = { token: async (u) => {
    const row = await prisma.user.findUnique({ where: { id: u }, select: { tokenVersion: true } });
    return signAccessToken({ userId: u, tokenVersion: row.tokenVersion });
  } };

  await cleanup();
  const d = await prisma.department.create({ data: { name: 'SK Dept', code: 'SKD1' } });
  ids.d = d.id;
  const pw = await hashPassword('TestPass123', 10);
  const mk = (email, name, dept) => prisma.user.create({ data: { email, fullName: name, passwordHash: pw, status: 'ACTIVE', departmentId: dept } });
  const da = await mk(E.daA, 'SK DeptAdmin', d.id);
  const org = await mk(E.orgA, 'SK Org', d.id);
  const ver = await mk(E.verA, 'SK Ver', d.id);
  const sta = await mk(E.stA, 'SK Student A', d.id);
  const stb = await mk(E.stB, 'SK Student B', d.id);
  const sc = await mk(E.scA, 'SK Scanner', d.id);
  Object.assign(ids, { da: da.id, org: org.id, ver: ver.id, sta: sta.id, stb: stb.id, sc: sc.id });

  const roleId = async (n) => (await prisma.role.findUnique({ where: { name: n } })).id;
  await prisma.userRole.create({ data: { userId: da.id, roleId: await roleId('DEPT_ADMIN'), departmentId: d.id } });
  await prisma.userRole.create({ data: { userId: org.id, roleId: await roleId('ORGANIZER'), departmentId: d.id } });
  for (const u of [ver, sta, stb, sc]) {
    await prisma.userRole.create({ data: { userId: u.id, roleId: await roleId('STUDENT') } });
  }

  ids.cat = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
  const now = Date.now();
  ids.ev = (await prisma.event.create({ data: {
    title: 'SK Test Event', slug: `sk-${Date.now()}`, description: 'x', categoryId: ids.cat, departmentId: d.id,
    createdById: org.id, status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
    startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
    registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
    capacity: 3, requiresApproval: false,
  } })).id;

  await prisma.eventAssignment.create({ data: { eventId: ids.ev, userId: org.id, assignmentType: 'ORGANIZER' } });
  await prisma.eventAssignment.create({ data: { eventId: ids.ev, userId: sc.id, assignmentType: 'SCANNER' } });
  await prisma.eventAssignment.create({ data: { eventId: ids.ev, userId: ver.id, assignmentType: 'PAYMENT_VERIFIER' } });
  const cfg = await prisma.eventPaymentConfig.create({ data: { eventId: ids.ev, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false, paymentDeadline: new Date(now + 5 * 864e5) } });
  await prisma.paymentMethodAccount.create({ data: { configId: cfg.id, method: 'BKASH', receiverAccount: '01812345678' } });
});

afterAll(async () => { if (prisma) { await cleanup(); await prisma.$disconnect(); } });

const auth = (t) => ({ Authorization: `Bearer ${t}` });

suite('Security — deeper probes', () => {
  it('SK1 (SEC-1 fixed): DEPT_ADMIN cannot read payment proof without being a verifier', async () => {
    // Student A pays with proof.
    const stTok = await helpers.token(ids.sta);
    const reg = await request(app).post(`/api/v1/events/${ids.ev}/registrations`).set(auth(stTok)).send({});
    const up = await request(app).post('/api/v1/media/uploads').set(auth(stTok))
      .field('purpose', 'PAYMENT_PROOF').attach('file', PNG_BYTES, { filename: 'p.png', contentType: 'image/png' });
    const sub = await request(app).post(`/api/v1/registrations/${reg.body.data.id}/payments`).set(auth(stTok))
      .send({ method: 'BKASH', amount: 500, reference: 'SK-PROOF-1', proofMediaId: up.body.data.id });
    expect(sub.status).toBe(201);

    // Dept admin holds payment:configure but is NOT an assigned verifier.
    const daTok = await helpers.token(ids.da);
    const res = await request(app).get(`/api/v1/payment-submissions/${sub.body.data.id}/proof`).set(auth(daTok));
    expect([403, 404]).toContain(res.status);

    // The assigned verifier CAN read it.
    const verTok = await helpers.token(ids.ver);
    const okRes = await request(app).get(`/api/v1/payment-submissions/${sub.body.data.id}/proof`).set(auth(verTok));
    expect(okRes.status).toBe(200);

    // And the owner can read their own.
    const own = await request(app).get(`/api/v1/payment-submissions/${sub.body.data.id}/proof`).set(auth(stTok));
    expect(own.status).toBe(200);
  });

  it('SK2 (SEC-4 fixed): DEPT_ADMIN cannot read submission detail without being a verifier', async () => {
    const regs = await prisma.registration.findMany({ where: { eventId: ids.ev }, select: { id: true } });
    const sub = await prisma.paymentSubmission.findFirst({ where: { registrationId: regs[0].id } });
    const daTok = await helpers.token(ids.da);
    const res = await request(app).get(`/api/v1/payment-submissions/${sub.id}`).set(auth(daTok));
    expect([403, 404]).toContain(res.status);

    const verTok = await helpers.token(ids.ver);
    const okRes = await request(app).get(`/api/v1/payment-submissions/${sub.id}`).set(auth(verTok));
    expect(okRes.status).toBe(200);
  });

  it('SK3 (SEC-3 fixed): a SCANNER sees check-in metadata but not participant names', async () => {
    const scTok = await helpers.token(ids.sc);
    const res = await request(app).get(`/api/v1/events/${ids.ev}/attendance`).set(auth(scTok));
    expect(res.status).toBe(200);
    // A scanner is not a manager → names withheld, and the meta says so.
    expect(res.body.meta.namesIncluded).toBe(false);
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('SK Student A');
  });

  it('SK3b (SEC-3 fixed): an organizer DOES see participant names', async () => {
    const orgTok = await helpers.token(ids.org);
    const res = await request(app).get(`/api/v1/events/${ids.ev}/attendance`).set(auth(orgTok));
    expect(res.status).toBe(200);
    expect(res.body.meta.namesIncluded).toBe(true);
  });

  it('SK3c: an event scanner cannot open full registration detail', async () => {
    const reg = await prisma.registration.findFirst({ where: { eventId: ids.ev } });
    const scTok = await helpers.token(ids.sc);
    const res = await request(app).get(`/api/v1/registrations/${reg.id}`).set(auth(scTok));
    expect([403, 404]).toContain(res.status);
  });

  it('SK3d: a payment verifier sees registration summary without participant answers', async () => {
    const reg = await prisma.registration.findFirst({ where: { eventId: ids.ev } });
    const verTok = await helpers.token(ids.ver);
    const res = await request(app).get(`/api/v1/registrations/${reg.id}`).set(auth(verTok));
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(reg.id);
    expect(res.body.data.answers).toBeUndefined();
    expect(res.body.data.documents).toBeUndefined();
  });

  it('SK11 (D-A fixed): duplicate payment reference is rejected globally, including concurrently', async () => {
    // Two different students submit the SAME reference concurrently.
    const now = Date.now();
    const ev = await prisma.event.create({ data: {
      title: 'SK Test DupRef', slug: `sk-dupref-${now}`, description: 'x', categoryId: ids.cat,
      departmentId: ids.d, createdById: ids.org, status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
      startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 10, requiresApproval: false,
    } });
    const cfg = await prisma.eventPaymentConfig.create({ data: { eventId: ev.id, isPaid: true, feeAmount: 500, currency: 'BDT', proofRequired: false, paymentDeadline: new Date(now + 5 * 864e5) } });
    await prisma.paymentMethodAccount.create({ data: { configId: cfg.id, method: 'BKASH', receiverAccount: '01812345678' } });

    const t1 = await helpers.token(ids.sta);
    const t2 = await helpers.token(ids.stb);
    const r1 = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(t1)).send({});
    const r2 = await request(app).post(`/api/v1/events/${ev.id}/registrations`).set(auth(t2)).send({});

    const REF = 'SK-DUP-RACE-1';
    const results = await Promise.all([
      request(app).post(`/api/v1/registrations/${r1.body.data.id}/payments`).set(auth(t1))
        .send({ method: 'BKASH', amount: 500, reference: REF }),
      request(app).post(`/api/v1/registrations/${r2.body.data.id}/payments`).set(auth(t2))
        .send({ method: 'BKASH', amount: 500, reference: REF }),
    ]);
    if (!results.some((r) => r.status === 201)) {
      console.log('SK11 regs:', r1.status, r2.status);
      console.log('SK11 results:', results.map((r) => `${r.status}:${JSON.stringify(r.body).slice(0, 160)}`).join('\n'));
    }

    const created = results.filter((r) => r.status === 201);
    expect(created.length).toBe(1);
    const conflicts = results.filter((r) => r.status === 409);
    expect(conflicts.length).toBe(1);

    // The stored reference is NORMALIZED (hyphens stripped), so query by the
    // normalized form, not the raw input.
    const count = await prisma.paymentSubmission.count({
      where: { referenceNormalized: REF.replace(/[^A-Za-z0-9]/g, '').toUpperCase() },
    });
    expect(count).toBe(1);
  });

  it('SK4: registration for a PRIVATE, non-published event is refused', async () => {
    const now = Date.now();
    const draft = await prisma.event.create({ data: {
      title: 'SK Test Draft', slug: `sk-draft-${Date.now()}`, description: 'x', categoryId: ids.cat,
      departmentId: ids.d, createdById: ids.org, status: 'DRAFT', visibility: 'PRIVATE', venue: 'H', timezone: 'Asia/Dhaka',
      startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 3, requiresApproval: false,
    } });
    const tok = await helpers.token(ids.sta);
    const res = await request(app).post(`/api/v1/events/${draft.id}/registrations`).set(auth(tok)).send({});
    expect(res.status).toBe(404); // hidden, not just refused
  });

  it('SK5: capacity cannot be bypassed by racing many registrations', async () => {
    const now = Date.now();
    const small = await prisma.event.create({ data: {
      title: 'SK Test Small', slug: `sk-small-${Date.now()}`, description: 'x', categoryId: ids.cat,
      departmentId: ids.d, createdById: ids.org, status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
      startAt: new Date(now + 10 * 864e5), endAt: new Date(now + 10 * 864e5 + 36e5),
      registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 8 * 864e5),
      capacity: 1, requiresApproval: false,
    } });
    await prisma.eventPaymentConfig.create({ data: { eventId: small.id, isPaid: false, feeAmount: 0 } });

    const toks = await Promise.all([ids.sta, ids.stb].map((u) => helpers.token(u)));
    const results = await Promise.all(toks.map((t) =>
      request(app).post(`/api/v1/events/${small.id}/registrations`).set(auth(t)).send({})));
    const created = results.filter((r) => r.status === 201);
    console.log('SK5 concurrent created =', created.length);
    expect(created.length).toBeLessThanOrEqual(1);
  });

  it('SK6: unverified payment cannot be self-verified by its owner', async () => {
    const sub = await prisma.paymentSubmission.findFirst({ where: { registration: { eventId: ids.ev } } });
    const stTok = await helpers.token(ids.sta);
    const res = await request(app).post(`/api/v1/payment-submissions/${sub.id}/verify`).set(auth(stTok)).send({});
    expect([403, 404]).toContain(res.status);
    const after = await prisma.paymentSubmission.findUnique({ where: { id: sub.id } });
    expect(after.status).not.toBe('VERIFIED');
  });

  it('SK7: scanner of event A cannot check in using event B path', async () => {
    const now = Date.now();
    const evB = await prisma.event.create({ data: {
      title: 'SK Test Event B', slug: `sk-b-${Date.now()}`, description: 'x', categoryId: ids.cat,
      departmentId: ids.d, createdById: ids.org, status: 'PUBLISHED', visibility: 'PUBLIC', venue: 'H', timezone: 'Asia/Dhaka',
      startAt: new Date(now + 36e5), endAt: new Date(now + 5 * 36e5),
      registrationOpenAt: new Date(now - 864e5), registrationCloseAt: new Date(now + 30 * 60e3),
      capacity: 50, requiresApproval: false,
    } });
    const tok = await helpers.token(ids.sc);
    const res = await request(app).post(`/api/v1/events/${evB.id}/attendance/check-in`).set(auth(tok)).send({ token: 'x'.repeat(43) });
    expect([403, 404]).toContain(res.status);
  });

  it('SK8: login does not reveal whether an account exists', async () => {
    const known = await request(app).post('/api/v1/auth/login').send({ email: E.stA, password: 'WrongPass1' });
    const unknown = await request(app).post('/api/v1/auth/login').send({ email: 'nobody-here@kyau.edu.bd', password: 'WrongPass1' });
    expect(known.status).toBe(unknown.status);
    expect(known.body.message).toBe(unknown.body.message);
  });

  it('SK9: logout requires a valid access token (no token-free revocation)', async () => {
    const res = await request(app).post('/api/v1/auth/logout').send({ refreshToken: 'x'.repeat(40) });
    expect(res.status).toBe(401);
  });

  it('SK10: report CSV of a private event is not fetchable without auth', async () => {
    const res = await request(app).get(`/api/v1/events/${ids.ev}/reports/participants.csv`);
    expect(res.status).toBe(401);
  });
});
