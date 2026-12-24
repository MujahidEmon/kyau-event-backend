import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
let prisma;
let helpers;
let ids = {};

const EMAIL_A = 'avatar-a@kyau.edu.bd';
const EMAIL_B = 'avatar-b@kyau.edu.bd';

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { email: { in: [EMAIL_A, EMAIL_B] } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  if (userIds.length) {
    await prisma.mediaAsset.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await prisma.auditLog.deleteMany({
      where: { OR: [{ actorId: { in: userIds } }, { targetId: { in: userIds } }] },
    });
  }
  await prisma.user.deleteMany({ where: { email: { in: [EMAIL_A, EMAIL_B] } } });
}

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'avatar-secret-0123456789';
  const { getPrisma } = await import('../src/config/prisma.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const { signAccessToken } = await import('../src/modules/auth/token.service.js');
  const { createApp } = await import('../src/app.js');
  prisma = getPrisma();
  app = createApp();

  helpers = {
    token: async (userId) => {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
      return signAccessToken({ userId, tokenVersion: user.tokenVersion });
    },
  };

  await cleanup();
  const passwordHash = await hashPassword('AvatarPass123', 10);
  const a = await prisma.user.create({
    data: { email: EMAIL_A, fullName: 'Avatar A', passwordHash, status: 'ACTIVE' },
  });
  const b = await prisma.user.create({
    data: { email: EMAIL_B, fullName: 'Avatar B', passwordHash, status: 'ACTIVE' },
  });
  ids = { a: a.id, b: b.id };
});

afterAll(async () => {
  if (prisma) {
    await cleanup();
    await prisma.$disconnect();
  }
});

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const upload = (token, purpose, filename, contentType) =>
  request(app)
    .post('/api/v1/media/uploads')
    .set(auth(token))
    .field('purpose', purpose)
    .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { filename, contentType });

suite('Profile picture integration (real DB)', () => {
  it('uploads a profile photo, attaches it, and returns it from identity endpoints', async () => {
    const token = await helpers.token(ids.a);
    const up = await upload(token, 'PROFILE_PHOTO', 'avatar.jpg', 'image/jpeg');
    expect(up.status).toBe(201);
    expect(up.body.data.purpose).toBe('PROFILE_PHOTO');

    const assetId = up.body.data.id;
    const patch = await request(app)
      .patch('/api/v1/users/me')
      .set(auth(token))
      .send({ avatarMediaId: assetId });
    expect(patch.status).toBe(200);
    expect(patch.body.data.avatarMediaId).toBe(assetId);

    const authMe = await request(app).get('/api/v1/auth/me').set(auth(token));
    expect(authMe.status).toBe(200);
    expect(authMe.body.data.avatarMediaId).toBe(assetId);

    const usersMe = await request(app).get('/api/v1/users/me').set(auth(token));
    expect(usersMe.status).toBe(200);
    expect(usersMe.body.data.avatarMediaId).toBe(assetId);

    const content = await request(app)
      .get(`/api/v1/media/${assetId}/content`)
      .set(auth(token));
    expect(content.status).toBe(200);
    expect(content.headers['content-type']).toContain('image/jpeg');
  });

  it('rejects another user’s photo and a photo uploaded for the wrong purpose', async () => {
    const tokenA = await helpers.token(ids.a);
    const tokenB = await helpers.token(ids.b);
    const ownPhoto = await upload(tokenA, 'PROFILE_PHOTO', 'own.jpg', 'image/jpeg');
    const cover = await upload(tokenA, 'EVENT_COVER', 'cover.jpg', 'image/jpeg');

    const wrongPurpose = await request(app)
      .patch('/api/v1/users/me')
      .set(auth(tokenA))
      .send({ avatarMediaId: cover.body.data.id });
    expect(wrongPurpose.status).toBe(400);
    expect(wrongPurpose.body.code).toBe('validation_error');

    const stolen = await request(app)
      .patch('/api/v1/users/me')
      .set(auth(tokenB))
      .send({ avatarMediaId: ownPhoto.body.data.id });
    expect(stolen.status).toBe(400);
    expect(stolen.body.code).toBe('validation_error');

    const crossRead = await request(app)
      .get(`/api/v1/media/${ownPhoto.body.data.id}/content`)
      .set(auth(tokenB));
    expect([403, 404]).toContain(crossRead.status);
  });

  it('rejects non-image files uploaded as PROFILE_PHOTO', async () => {
    const token = await helpers.token(ids.b);
    const res = await upload(token, 'PROFILE_PHOTO', 'avatar.pdf', 'application/pdf');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
  });

  it('clears the profile picture with null', async () => {
    const token = await helpers.token(ids.a);
    const cleared = await request(app)
      .patch('/api/v1/users/me')
      .set(auth(token))
      .send({ avatarMediaId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.avatarMediaId).toBeNull();
  });
});
