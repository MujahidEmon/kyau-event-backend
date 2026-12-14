import { Resend } from 'resend';
import { getPrisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { assertEventPermission } from '../access-control/access-control.service.js';
import { renderEmail } from './email.templates.js';

/**
 * Durable email outbox with Resend delivery.
 *
 * Correctness rule: email is never on the critical path. A missing provider, a
 * provider error, or a rendering error must never fail or roll back a
 * registration, ticket, or certificate. Failures are recorded and retried.
 */

const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

function maskEmail(email) {
  const [local, domain] = String(email ?? '').split('@');
  if (!domain) return '***';
  const visible = local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(1, local.length - 2))}@${domain}`;
}

/**
 * Queue an email. Idempotent per `dedupeKey`: calling twice for the same
 * registration/certificate never sends twice.
 */
export async function queueEmail({ dedupeKey, eventId = null, toEmail, subject, template, payload = null }) {
  try {
    const prisma = getPrisma();
    const status = env.RESEND_API_KEY ? 'PENDING' : 'SKIPPED';

    await prisma.emailOutbox.upsert({
      where: { dedupeKey },
      update: {},
      create: {
        dedupeKey,
        eventId,
        toEmail,
        subject,
        template,
        payload,
        status,
      },
    });

    if (!env.RESEND_API_KEY) {
      logger.info({ template, dedupeKey }, 'email_skipped_no_provider');
    }
    return { queued: true, status };
  } catch (err) {
    logger.warn({ err, template, dedupeKey }, 'email_queue_failed');
    return { queued: false };
  }
}

async function sendWithResend(resend, row) {
  const rendered = await renderEmail(row.template, row.payload ?? {});
  const result = await resend.emails.send({
    from: env.RESEND_FROM_EMAIL,
    to: row.toEmail,
    subject: row.subject,
    html: rendered.html,
    attachments: rendered.attachments ?? [],
  });
  if (result?.error) {
    throw new Error(result.error.message || 'resend_error');
  }
  return result?.data ?? {};
}

/**
 * Process due outbox rows. Intended to be called by the interval worker and by
 * tests directly. Returns counts so callers can log progress.
 */
export async function processOutbox({ limit = 20 } = {}) {
  if (!env.RESEND_API_KEY) {
    return { processed: 0, sent: 0, failed: 0, skipped: true };
  }

  const prisma = getPrisma();
  const rows = await prisma.emailOutbox.findMany({
    where: {
      status: { in: ['PENDING', 'FAILED'] },
      attempts: { lt: MAX_ATTEMPTS },
      nextAttemptAt: { lte: new Date() },
    },
    orderBy: [{ createdAt: 'asc' }],
    take: limit,
    select: { id: true, template: true, payload: true, toEmail: true, subject: true, attempts: true },
  });

  if (rows.length === 0) return { processed: 0, sent: 0, failed: 0, skipped: false };

  const resend = new Resend(env.RESEND_API_KEY);
  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      await sendWithResend(resend, row);
      await prisma.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          attempts: { increment: 1 },
          lastError: null,
          // Drop the payload once delivered: it may contain a one-time ticket
          // token that should not remain at rest.
          payload: null,
        },
      });
      sent += 1;
    } catch (err) {
      const attempts = row.attempts + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      const backoffMs = Math.min(MAX_BACKOFF_MS, 2 ** attempts * 60_000);

      await prisma.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: exhausted ? 'FAILED' : 'PENDING',
          attempts,
          lastError: String(err?.message ?? err).slice(0, 500),
          nextAttemptAt: new Date(Date.now() + backoffMs),
        },
      });
      failed += 1;
      logger.warn({ err, emailId: row.id, attempts }, 'email_delivery_failed');
    }
  }

  return { processed: rows.length, sent, failed, skipped: false };
}

/** Queue the ticket email for a confirmed registration. Safe to call repeatedly. */
export async function queueTicketEmailForRegistration(registrationId) {
  try {
    const prisma = getPrisma();
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true,
        userId: true,
        status: true,
        event: { select: { id: true, title: true, startAt: true, venue: true } },
        user: { select: { fullName: true, email: true } },
      },
    });

    if (!registration || registration.status !== 'CONFIRMED' || !registration.user?.email) {
      return { queued: false };
    }

    // The active ticket stores only a hash. Refreshing it here yields a raw token
    // for the QR without persisting it anywhere except the transient outbox
    // payload (cleared after delivery).
    let ticketToken = null;
    try {
      const { getMyTicket } = await import('../attendance/tickets.service.js');
      const view = await getMyTicket(registration.userId, registration.id);
      ticketToken = view.token;
    } catch (err) {
      logger.warn({ err, registrationId }, 'ticket_email_token_unavailable');
    }

    return queueEmail({
      dedupeKey: `ticket:${registration.id}`,
      eventId: registration.event.id,
      toEmail: registration.user.email,
      subject: `Your ticket for ${registration.event.title}`,
      template: 'ticket',
      payload: {
        participantName: registration.user.fullName,
        eventTitle: registration.event.title,
        eventDate: registration.event.startAt,
        venue: registration.event.venue,
        registrationId: registration.id,
        ticketToken,
      },
    });
  } catch (err) {
    logger.warn({ err, registrationId }, 'ticket_email_queue_failed');
    return { queued: false };
  }
}

/** Queue a certificate-issued email (link-based; no PDF stored in the outbox). */
export async function queueCertificateEmail(certificate) {
  try {
    const verifyBase = env.CERTIFICATE_VERIFY_BASE_URL || env.PUBLIC_APP_URL;
    const verifyUrl = verifyBase
      ? `${verifyBase.replace(/\/$/, '')}/api/v1/certificates/verify/${certificate.verificationCode}`
      : null;

    return queueEmail({
      dedupeKey: `certificate:${certificate.id}`,
      eventId: certificate.eventId,
      toEmail: certificate.recipientEmail,
      subject: `Your certificate for ${certificate.eventTitle}`,
      template: 'certificate',
      payload: {
        recipientName: certificate.recipientName,
        eventTitle: certificate.eventTitle,
        certificateNumber: certificate.certificateNumber,
        issuedAt: certificate.issuedAt,
        verifyUrl,
      },
    });
  } catch (err) {
    logger.warn({ err, certificateId: certificate?.id }, 'certificate_email_queue_failed');
    return { queued: false };
  }
}

/** Delivery status for an event, without exposing recipient addresses. */
export async function listEventDeliveries(principal, eventId, query) {
  await assertEventPermission(principal, eventId, ['report:read_assigned', 'event:update'], {
    mode: 'any',
  });

  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId };

  const [total, rows] = await prisma.$transaction([
    prisma.emailOutbox.count({ where }),
    prisma.emailOutbox.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        template: true,
        status: true,
        attempts: true,
        lastError: true,
        sentAt: true,
        createdAt: true,
        toEmail: true,
      },
    }),
  ]);

  return {
    data: rows.map((row) => ({
      id: row.id,
      template: row.template,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError ? row.lastError.slice(0, 200) : null,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
      recipient: maskEmail(row.toEmail),
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}
