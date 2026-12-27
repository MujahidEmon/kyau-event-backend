import { getPrisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { NOTIFICATION_TYPES, insertNotifications, notify, pushNotifications } from './notifications.service.js';

/** Notices about the event itself: published, moved, about to start. */

const HOUR_MS = 3_600_000;
const BATCH_SIZE = 1000;
const ACTIVE_REGISTRATIONS = ['PENDING', 'APPROVED', 'CONFIRMED', 'WAITLISTED'];
// Any constant works; it only has to be the same in every server process.
const REMINDER_LOCK = 72_650_114;

/** Each reminder is sent once, between `hours` and `untilHours` before the start. */
const REMINDERS = [
  { key: '24h', hours: 24, untilHours: 1 },
  { key: '1h', hours: 1, untilHours: 0 },
];

function formatWhen(value, timeZone) {
  const options = { dateStyle: 'medium', timeStyle: 'short', hour12: true };
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timeZone || 'Asia/Dhaka' }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'Asia/Dhaka' }).format(new Date(value));
  }
}

const placeOf = (event) => event.venueRef?.name ?? event.venue ?? null;

function whenAndWhere(event) {
  const place = placeOf(event);
  return `${formatWhen(event.startAt, event.timezone)}${place ? `, ${place}` : ''}`;
}

/** What a participant plans around. ISO strings, so it can be kept in an audit row. */
export function scheduleOf(event) {
  return {
    startAt: new Date(event.startAt).toISOString(),
    endAt: new Date(event.endAt).toISOString(),
    venue: placeOf(event),
  };
}

/** 'time', 'venue', 'time and venue', or null when nothing moved. */
export function describeScheduleChange(before, after) {
  if (!before || !after) return null;
  const time = before.startAt !== after.startAt || before.endAt !== after.endAt;
  const venue = (before.venue ?? null) !== (after.venue ?? null);
  if (time && venue) return 'time and venue';
  if (time) return 'time';
  return venue ? 'venue' : null;
}

/** Tell the students who can take part. A private event is never announced. */
export async function notifyEventPublished(event) {
  if (event.visibility !== 'PUBLIC') return;
  const students = await getPrisma().user.findMany({
    where: {
      status: 'ACTIVE',
      id: { not: event.createdById },
      userRoles: { some: { role: { name: 'STUDENT' } } },
      ...(event.audience === 'UNIVERSITY' ? {} : { departmentId: event.departmentId }),
    },
    select: { id: true },
  });
  for (let i = 0; i < students.length; i += BATCH_SIZE) {
    await notify(
      students.slice(i, i + BATCH_SIZE).map(({ id }) => ({
        userId: id,
        type: NOTIFICATION_TYPES.EVENT_PUBLISHED,
        title: 'New event',
        body: `${event.title}: ${whenAndWhere(event)}`,
        data: { eventId: event.id },
      })),
    );
  }
}

/** Tell everyone with a live registration that the time or venue moved. */
export async function notifyScheduleChanged(event, previousSchedule) {
  const changed = describeScheduleChange(previousSchedule, scheduleOf(event));
  if (!changed || new Date(event.endAt).getTime() <= Date.now()) return;

  const rows = await getPrisma().registration.findMany({
    where: { eventId: event.id, status: { in: ACTIVE_REGISTRATIONS } },
    select: { userId: true },
  });
  const userIds = [...new Set(rows.map((r) => r.userId))];
  for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
    await notify(
      userIds.slice(i, i + BATCH_SIZE).map((userId) => ({
        userId,
        type: NOTIFICATION_TYPES.EVENT_UPDATE,
        title: 'Event update',
        body: `${event.title}: the ${changed} changed. Now: ${whenAndWhere(event)}`,
        data: { eventId: event.id },
      })),
    );
  }
}

/**
 * Send the reminders that are due. The saved notification is the record that a
 * reminder was sent, and it carries the start time, so a moved event reminds
 * again. The lock stops two server processes from sending the same one.
 */
export async function sendDueReminders({ now = new Date() } = {}) {
  const rows = await getPrisma().$transaction(async (tx) => {
    const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${REMINDER_LOCK}::bigint) AS locked`;
    if (!locked) return [];

    const saved = [];
    for (const { key, hours, untilHours } of REMINDERS) {
      const events = await tx.event.findMany({
        where: {
          status: 'PUBLISHED',
          startAt: {
            gt: new Date(now.getTime() + untilHours * HOUR_MS),
            lte: new Date(now.getTime() + hours * HOUR_MS),
          },
        },
        select: {
          id: true, title: true, startAt: true, timezone: true, venue: true,
          venueRef: { select: { name: true } },
        },
      });

      for (const event of events) {
        const startAt = event.startAt.toISOString();
        // Someone confirmed after the reminder moment has only just seen the time.
        const registrations = await tx.registration.findMany({
          where: {
            eventId: event.id,
            status: 'CONFIRMED',
            confirmedAt: { lte: new Date(event.startAt.getTime() - hours * HOUR_MS) },
          },
          select: { userId: true },
        });
        if (registrations.length === 0) continue;

        const sent = await tx.notification.findMany({
          where: {
            type: NOTIFICATION_TYPES.EVENT_REMINDER,
            userId: { in: registrations.map((r) => r.userId) },
            AND: [
              { data: { path: ['eventId'], equals: event.id } },
              { data: { path: ['reminder'], equals: key } },
              { data: { path: ['startAt'], equals: startAt } },
            ],
          },
          select: { userId: true },
        });
        const done = new Set(sent.map((n) => n.userId));
        const due = [...new Set(registrations.map((r) => r.userId))].filter((id) => !done.has(id));

        for (let i = 0; i < due.length; i += BATCH_SIZE) {
          saved.push(
            ...(await insertNotifications(
              due.slice(i, i + BATCH_SIZE).map((userId) => ({
                userId,
                type: NOTIFICATION_TYPES.EVENT_REMINDER,
                title: 'Event reminder',
                body: `${event.title} starts soon: ${whenAndWhere(event)}`,
                data: { eventId: event.id, reminder: key, startAt },
              })),
              tx,
            )),
          );
        }
      }
    }
    return saved;
  }, { timeout: 30_000 });

  // Phones are told only after the rows are committed.
  pushNotifications(rows);
  return { sent: rows.length };
}

let timer = null;
let running = false;

export function startReminderWorker({ intervalMs = 60_000 } = {}) {
  if (timer || env.isTest || !env.DATABASE_URL) return;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await sendDueReminders();
      if (result.sent > 0) logger.info(result, 'event_reminders_sent');
    } catch (err) {
      logger.warn({ err }, 'event_reminders_failed');
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
}

export function stopReminderWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}
