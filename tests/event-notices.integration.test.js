import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { waitForCondition } from './helpers/wait.js';

const dbUrl = process.env.TEST_DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

const HOUR = 36e5;
const ids = {};
let app;
let prisma;
let signAccessToken;
let sendDueReminders;

async function cleanup() {
  const mine = { event: { title: { startsWith: 'EN Test' } } };
  await prisma.registrationStatusHistory.deleteMany({ where: { registration: mine } });
  await prisma.registration.deleteMany({ where: mine });
  await prisma.event.deleteMany({ where: mine.event });
  await prisma.venue.deleteMany({ where: { name: { startsWith: 'EN Test' } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'en-' } } });
  await prisma.department.deleteMany({ where: { code: { in: ['END1', 'END2'] } } });
}

beforeAll(async () => {
  if (!dbUrl) return;
  process.env.JWT_ACCESS_SECRET ||= 'en-access-secret-0123456789';
  prisma = (await import('../src/config/prisma.js')).getPrisma();
  ({ signAccessToken } = await import('../src/modules/auth/token.service.js'));
  ({ sendDueReminders } = await import('../src/modules/notifications/event-notices.service.js'));
  app = (await import('../src/app.js')).createApp();
  await cleanup();

  ids.d1 = (await prisma.department.create({ data: { name: 'EN Dept One', code: 'END1' } })).id;
  ids.d2 = (await prisma.department.create({ data: { name: 'EN Dept Two', code: 'END2' } })).id;
  const people = [
    ['superAdmin', 'SUPER_ADMIN', null],
    ['superAdmin2', 'SUPER_ADMIN', null],
    ['hod', 'DEPT_ADMIN', ids.d1],
    ['studentA', 'STUDENT', ids.d1],
    ['studentB', 'STUDENT', ids.d2],
    ['inactive', 'STUDENT', ids.d1, 'INACTIVE'],
  ];
  for (const [key, roleName, departmentId, status = 'ACTIVE'] of people) {
    const role = await prisma.role.findUnique({ where: { name: roleName } });
    const user = await prisma.user.create({
      data: { email: `en-${key.toLowerCase()}@kyau.edu.bd`, fullName: `EN ${key}`, passwordHash: 'x', status, departmentId },
    });
    ids[key] = user.id;
    await prisma.userRole.create({
      data: { userId: user.id, roleId: role.id, departmentId: roleName === 'DEPT_ADMIN' ? departmentId : null },
    });
  }
  ids.seminar = (await prisma.eventCategory.findUnique({ where: { slug: 'seminar' } })).id;
});

afterAll(async () => {
  if (!prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

async function call(userId, method, path, body = {}) {
  const { tokenVersion } = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
  const res = await request(app)[method](`/api/v1${path}`)
    .set('Authorization', `Bearer ${signAccessToken({ userId, tokenVersion })}`)
    .send(body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body.data;
}

const day = (n) => new Date(Date.now() + n * 24 * HOUR).toISOString();
const createEvent = (userId, overrides = {}) =>
  call(userId, 'post', '/events', {
    title: `EN Test ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Event notices test',
    categoryId: ids.seminar,
    startAt: day(10),
    endAt: day(10.1),
    registrationOpenAt: day(-1),
    registrationCloseAt: day(8),
    capacity: 100,
    requiresApproval: false,
    venue: 'Old Hall',
    visibility: 'PUBLIC',
    ...overrides,
  });

const notices = (eventId, type) =>
  prisma.notification.findMany({
    where: { type, data: { path: ['eventId'], equals: eventId }, user: { email: { startsWith: 'en-' } } },
    orderBy: { createdAt: 'asc' },
  });
const userIds = (rows) => rows.map((r) => r.userId).sort();
const arrived = (eventId, type, count) =>
  waitForCondition(async () => (await notices(eventId, type)).length >= count);
/** Give a wrongly sent notice time to show up before asserting there is none. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const register = (eventId, userId, status = 'CONFIRMED', confirmedAt = new Date(Date.now() - 72 * HOUR)) =>
  prisma.registration.create({
    data: {
      eventId, userId, status, registeredAt: new Date(Date.now() - 72 * HOUR),
      confirmedAt: status === 'CONFIRMED' ? confirmedAt : null,
    },
  });

suite('New event notice', () => {
  it('reaches active students once, and nobody else', async () => {
    const event = await createEvent(ids.superAdmin);
    await settle();
    expect(await notices(event.id, 'EVENT_PUBLISHED')).toHaveLength(0);

    await call(ids.superAdmin, 'post', `/events/${event.id}/submit`);
    expect(await arrived(event.id, 'EVENT_PUBLISHED', 2)).toBe(true);
    const rows = await notices(event.id, 'EVENT_PUBLISHED');
    expect(userIds(rows)).toEqual([ids.studentA, ids.studentB].sort());
    expect(rows[0].body).toContain('Old Hall');
  });

  it('stays inside the department, and skips private events', async () => {
    const own = await createEvent(ids.hod, { departmentId: ids.d1, audience: 'DEPARTMENT' });
    const hidden = await createEvent(ids.superAdmin, { visibility: 'PRIVATE' });
    await call(ids.hod, 'post', `/events/${own.id}/submit`);
    await call(ids.superAdmin, 'post', `/events/${own.id}/approve`);
    await call(ids.superAdmin, 'post', `/events/${hidden.id}/submit`);
    expect(await arrived(own.id, 'EVENT_PUBLISHED', 1)).toBe(true);
    await settle();
    expect(userIds(await notices(own.id, 'EVENT_PUBLISHED'))).toEqual([ids.studentA]);
    expect(await notices(hidden.id, 'EVENT_PUBLISHED')).toHaveLength(0);
  });
});

suite('Time or venue change notice', () => {
  it('is sent at once when the event stays live, and only for a real change', async () => {
    const event = await createEvent(ids.superAdmin);
    await call(ids.superAdmin, 'post', `/events/${event.id}/submit`);
    await register(event.id, ids.studentA);
    await register(event.id, ids.studentB, 'CANCELLED');

    await call(ids.superAdmin, 'patch', `/events/${event.id}`, { description: 'Only the text', venue: 'Old Hall' });
    await settle();
    expect(await notices(event.id, 'EVENT_UPDATE')).toHaveLength(0);

    await call(ids.superAdmin, 'patch', `/events/${event.id}`, { venue: 'New Hall' });
    expect(await arrived(event.id, 'EVENT_UPDATE', 1)).toBe(true);
    const rows = await notices(event.id, 'EVENT_UPDATE');
    expect(userIds(rows)).toEqual([ids.studentA]);
    expect(rows[0].body).toContain('the venue changed');
    expect(rows[0].body).toContain('New Hall');
  });

  it('waits for approval, and does not announce the event as new again', async () => {
    const event = await createEvent(ids.hod, { departmentId: ids.d1 });
    await call(ids.hod, 'post', `/events/${event.id}/submit`);
    await call(ids.superAdmin, 'post', `/events/${event.id}/approve`);
    expect(await arrived(event.id, 'EVENT_PUBLISHED', 2)).toBe(true);
    await register(event.id, ids.studentA, 'PENDING');

    const edited = await call(ids.hod, 'patch', `/events/${event.id}`, {
      venue: 'New Hall', startAt: day(9), registrationCloseAt: day(7),
    });
    expect(edited.status).toBe('PENDING_SUPER_ADMIN_APPROVAL');
    await settle();
    expect(await notices(event.id, 'EVENT_UPDATE')).toHaveLength(0);

    await call(ids.superAdmin2, 'post', `/events/${event.id}/approve`);
    expect(await arrived(event.id, 'EVENT_UPDATE', 1)).toBe(true);
    await settle();
    const rows = await notices(event.id, 'EVENT_UPDATE');
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('the time and venue changed');
    expect(await notices(event.id, 'EVENT_PUBLISHED')).toHaveLength(2);
  });

  it('says nothing after approval when only other details changed', async () => {
    const event = await createEvent(ids.hod, { departmentId: ids.d1 });
    await call(ids.hod, 'post', `/events/${event.id}/submit`);
    await call(ids.superAdmin, 'post', `/events/${event.id}/approve`);
    await register(event.id, ids.studentA);
    await call(ids.hod, 'patch', `/events/${event.id}`, { capacity: 120 });
    await call(ids.superAdmin, 'post', `/events/${event.id}/approve`);
    await settle();
    expect(await notices(event.id, 'EVENT_UPDATE')).toHaveLength(0);
  });
});

suite('Event reminders', () => {
  const direct = (startAt, status = 'PUBLISHED') =>
    prisma.event.create({
      data: {
        title: 'EN Test Reminder', slug: `en-test-${Math.random().toString(36).slice(2, 10)}`, description: 'x',
        categoryId: ids.seminar, createdById: ids.superAdmin, status, visibility: 'PUBLIC', venue: 'Hall',
        startAt, endAt: new Date(startAt.getTime() + HOUR), registrationOpenAt: new Date(Date.now() - 96 * HOUR),
        registrationCloseAt: new Date(startAt.getTime() - HOUR), capacity: 10, requiresApproval: false,
      },
    });

  it('sends one 24 hours before and one 1 hour before, even with two servers', async () => {
    const start = new Date(Date.now() + 30 * HOUR);
    const at = (hoursBefore) => ({ now: new Date(start.getTime() - hoursBefore * HOUR) });
    const event = await direct(start);
    await register(event.id, ids.studentA);
    await register(event.id, ids.studentB, 'PENDING');

    const count = async () => (await notices(event.id, 'EVENT_REMINDER')).length;
    await sendDueReminders(at(25));
    expect(await count()).toBe(0);
    await Promise.all([sendDueReminders(at(23.9)), sendDueReminders(at(23.9))]);
    await sendDueReminders(at(12));
    expect(await count()).toBe(1);
    await sendDueReminders(at(0.9));
    await sendDueReminders(at(0.5));
    expect(await count()).toBe(2);
    await sendDueReminders(at(-0.1));

    const rows = await notices(event.id, 'EVENT_REMINDER');
    expect(rows.map((r) => r.data.reminder)).toEqual(['24h', '1h']);
    expect(new Set(userIds(rows))).toEqual(new Set([ids.studentA]));
  });

  it('skips cancelled events and students confirmed after the reminder time', async () => {
    const start = new Date(Date.now() + 5 * HOUR);
    const cancelled = await direct(start, 'CANCELLED');
    const late = await direct(start);
    await register(cancelled.id, ids.studentA);
    await register(late.id, ids.studentA, 'CONFIRMED', new Date());
    await sendDueReminders();
    expect(await notices(cancelled.id, 'EVENT_REMINDER')).toHaveLength(0);
    expect(await notices(late.id, 'EVENT_REMINDER')).toHaveLength(0);
    await sendDueReminders({ now: new Date(start.getTime() - 0.5 * HOUR) });
    expect(await notices(late.id, 'EVENT_REMINDER')).toHaveLength(1);
  });
});
