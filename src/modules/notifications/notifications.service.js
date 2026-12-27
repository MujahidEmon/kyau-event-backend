import { getPrisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { dispatchPush } from './push.service.js';

/**
 * Notification types emitted in-app and fanned out via Expo push when the
 * recipient has registered mobile devices.
 */
export const NOTIFICATION_TYPES = Object.freeze({
  REGISTRATION_STATUS: 'REGISTRATION_STATUS',
  PAYMENT_STATUS: 'PAYMENT_STATUS',
  EVENT_ANNOUNCEMENT: 'EVENT_ANNOUNCEMENT',
  EVENT_UPDATE: 'EVENT_UPDATE',
  EVENT_APPROVAL_REQUEST: 'EVENT_APPROVAL_REQUEST',
  EVENT_APPROVAL_DECISION: 'EVENT_APPROVAL_DECISION',
  CERTIFICATE_ISSUED: 'CERTIFICATE_ISSUED',
  EVENT_ASSIGNMENT: 'EVENT_ASSIGNMENT',
  EVENT_PUBLISHED: 'EVENT_PUBLISHED',
  EVENT_REMINDER: 'EVENT_REMINDER',
});

/** Save notification rows. Pass a transaction client to save them atomically. */
export function insertNotifications(entries, client = getPrisma()) {
  return client.notification.createManyAndReturn({
    data: entries.map((e) => ({
      userId: e.userId,
      type: e.type,
      title: e.title,
      body: e.body,
      data: e.data ?? null,
    })),
    select: { id: true, userId: true, type: true, title: true, body: true, data: true },
  });
}

/** Send saved rows to the recipients' phones. Never throws or waits. */
export function pushNotifications(rows) {
  if (env.isTest || rows.length === 0) return;
  dispatchPush(
    rows.map((row) => ({
      userId: row.userId,
      type: row.type,
      title: row.title,
      body: row.body,
      data: row.data,
      notificationId: row.id,
    })),
  ).catch((err) => logger.warn({ err }, 'push_dispatch_failed'));
}

/**
 * Fire-and-forget notification emission.
 *
 * Core correctness (registration, payment, attendance) MUST NOT depend on
 * notification delivery (PROJECT_CONTEXT §5.12). Every failure here is swallowed
 * and logged; callers never await failure paths and never roll back because a
 * notification could not be written.
 *
 * Call this AFTER the business transaction commits, never inside it, so a
 * notification write can never abort or delay a critical workflow.
 */
export async function notify(entries) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (list.length === 0) return { delivered: 0 };

  try {
    const rows = await insertNotifications(list);
    pushNotifications(rows);

    return { delivered: rows.length };
  } catch (err) {
    // Never propagate: notification delivery is non-critical.
    logger.warn({ err }, 'notification_delivery_failed');
    return { delivered: 0 };
  }
}

/** Safe helper for a single recipient. */
export function notifyOne(userId, type, title, body, data = null) {
  return notify({ userId, type, title, body, data });
}

// ---------------------------------------------------------------------------
// Domain helpers (thin wrappers so callers do not hardcode copy)
// ---------------------------------------------------------------------------

export function notifyRegistrationStatus(userId, { registrationId, eventTitle, status, reason }) {
  return notifyOne(
    userId,
    NOTIFICATION_TYPES.REGISTRATION_STATUS,
    'Registration update',
    reason
      ? `Your registration for "${eventTitle}" is now ${status}. Reason: ${reason}`
      : `Your registration for "${eventTitle}" is now ${status}.`,
    { registrationId, status },
  );
}

export function notifyPaymentStatus(userId, { registrationId, eventTitle, status, reason }) {
  return notifyOne(
    userId,
    NOTIFICATION_TYPES.PAYMENT_STATUS,
    'Payment update',
    reason
      ? `Your payment for "${eventTitle}" is now ${status}. Reason: ${reason}`
      : `Your payment for "${eventTitle}" is now ${status}.`,
    { registrationId, status },
  );
}

export function notifyEventAnnouncement(recipientIds, { eventId, eventTitle, title }) {
  return notify(
    recipientIds.map((userId) => ({
      userId,
      type: NOTIFICATION_TYPES.EVENT_ANNOUNCEMENT,
      title: 'New announcement',
      body: `${eventTitle}: ${title}`,
      data: { eventId },
    })),
  );
}

export function notifyEventUpdate(recipientIds, { eventId, eventTitle, message }) {
  return notify(
    recipientIds.map((userId) => ({
      userId,
      type: NOTIFICATION_TYPES.EVENT_UPDATE,
      title: 'Event update',
      body: `${eventTitle}: ${message}`,
      data: { eventId },
    })),
  );
}

export function notifyEventApprovalRequest(recipientIds, { eventId, eventTitle, stage }) {
  return notify(
    recipientIds.map((userId) => ({
      userId,
      type: NOTIFICATION_TYPES.EVENT_APPROVAL_REQUEST,
      title: 'Event awaiting approval',
      body: `"${eventTitle}" is awaiting ${stage === 'HOD' ? 'HOD' : 'Super Admin'} approval.`,
      data: { eventId, stage },
    })),
  );
}

export function notifyEventApprovalDecision(userId, { eventId, eventTitle, status, stage, reason }) {
  const statusLabel =
    status === 'PUBLISHED'
      ? 'approved and published'
      : status === 'APPROVED'
        ? 'approved'
        : status === 'REJECTED'
          ? 'rejected'
          : status;
  return notifyOne(
    userId,
    NOTIFICATION_TYPES.EVENT_APPROVAL_DECISION,
    'Event approval update',
    reason
      ? `"${eventTitle}" is now ${statusLabel} at the ${stage} stage. Reason: ${reason}`
      : `"${eventTitle}" is now ${statusLabel} at the ${stage} stage.`,
    { eventId, status, stage },
  );
}

export function notifyCertificateIssued(userId, { eventId, eventTitle, certificateId }) {
  return notifyOne(
    userId,
    NOTIFICATION_TYPES.CERTIFICATE_ISSUED,
    'Certificate issued',
    `Your certificate for "${eventTitle}" is available.`,
    { eventId, certificateId },
  );
}

export function notifyEventAssignment(userId, { eventId, eventTitle, roleLabel, action = 'ASSIGNED' }) {
  const title =
    action === 'REMOVED'
      ? 'Event role removed'
      : action === 'UPDATED'
        ? 'Event role updated'
        : 'New event role assigned';
  const body =
    action === 'REMOVED'
      ? `Your role "${roleLabel}" on "${eventTitle}" was removed.`
      : action === 'UPDATED'
        ? `Your role on "${eventTitle}" is now "${roleLabel}".`
        : `You were assigned as "${roleLabel}" for "${eventTitle}". Open the event to see your tasks.`;
  return notifyOne(userId, NOTIFICATION_TYPES.EVENT_ASSIGNMENT, title, body, {
    eventId,
    roleLabel,
    action,
  });
}
