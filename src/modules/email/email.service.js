import { Resend } from 'resend';
import nodemailer from 'nodemailer';
import { getPrisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ConflictError, NotFoundError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { assertEventPermission } from '../access-control/access-control.service.js';
import { ticketQrTokenForTicket, issueTicket } from '../attendance/tickets.service.js';
import { renderCertificatePdf } from '../certificates/certificate-pdf.js';
import { certificateVerifyUrl } from '../../utils/certificate-url.js';
import { renderEmail, renderTicketEmail } from './email.templates.js';

/**
 * Durable email outbox with Resend delivery.
 *
 * Correctness rule: email is never on the critical path. A missing provider, a
 * provider error, or a rendering error must never fail or roll back a
 * registration, ticket, or certificate. Failures are recorded and retried.
 */

const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
// A claimed row's nextAttemptAt is bumped into the future as a lease so a
// second worker cannot claim the same row until this lease expires.
const OUTBOX_LEASE_MS = 5 * 60 * 1000;

/** True when either SMTP or Resend is configured for delivery. */
export function isEmailConfigured() {
  return Boolean(env.SMTP_HOST || env.RESEND_API_KEY);
}

function useSmtpTransport() {
  return Boolean(env.SMTP_HOST);
}

let smtpTransport = null;

function getSmtpTransport() {
  if (smtpTransport) return smtpTransport;
  smtpTransport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: Boolean(env.SMTP_SECURE) || env.SMTP_PORT === 465,
    ...(env.SMTP_USER
      ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } }
      : {}),
  });
  return smtpTransport;
}

function senderAddress() {
  return env.SMTP_FROM || env.RESEND_FROM_EMAIL;
}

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
export async function queueEmail({
  dedupeKey,
  eventId = null,
  toEmail,
  subject,
  template,
  payload = null,
  force = false,
  immediate = true,
}) {
  try {
    const prisma = getPrisma();
    const configured = isEmailConfigured();
    const status = configured ? 'PENDING' : 'SKIPPED';
    // Without a provider there is no reason to retain a payload at rest.
    const storedPayload = configured ? payload : null;
    const data = { eventId, toEmail, subject, template, payload: storedPayload, status };

    await prisma.emailOutbox.upsert({
      where: { dedupeKey },
      update: force
        ? {
            ...data,
            attempts: 0,
            lastError: null,
            sentAt: null,
            nextAttemptAt: new Date(),
          }
        : {},
      create: { dedupeKey, ...data },
    });

    if (!configured) {
      logger.info({ template, dedupeKey }, 'email_skipped_no_provider');
    } else if (immediate) {
      // Attempt immediate delivery in the background; the worker retries if
      // this pass fails.
      processOutbox({ limit: 5 }).catch(() => {});
    }
    return { queued: true, status };
  } catch (err) {
    logger.warn({ err, template, dedupeKey }, 'email_queue_failed');
    return { queued: false };
  }
}

function ticketTokenForPayload(payload) {
  if (!payload || payload.ticketToken || !payload.ticketId) return payload;
  return {
    ...payload,
    ticketToken: ticketQrTokenForTicket({
      id: payload.ticketId,
      issuedAt: payload.ticketIssuedAt,
    }),
  };
}

/**
 * Render the branded certificate PDF at send time and attach it to the email.
 * Keeping the PDF out of the outbox row avoids storing large binary payloads.
 */
async function certificatePayloadWithPdf(payload) {
  if (!payload || !payload.certificateId) return payload ?? {};
  try {
    const certificate = await getPrisma().certificate.findUnique({
      where: { id: payload.certificateId },
      select: {
        certificateNumber: true,
        recipientName: true,
        eventTitle: true,
        issuedAt: true,
        verificationCode: true,
        event: {
          select: {
            certificateConfig: { select: { title: true, bodyTemplate: true } },
          },
        },
      },
    });
    if (!certificate) return payload;

    const pdf = await renderCertificatePdf({
      title: certificate.event?.certificateConfig?.title || 'Certificate of Participation',
      body: certificate.event?.certificateConfig?.bodyTemplate || '',
      recipientName: certificate.recipientName,
      eventTitle: certificate.eventTitle,
      certificateNumber: certificate.certificateNumber,
      issuedAt: certificate.issuedAt,
      verificationCode: certificate.verificationCode,
    });

    const rest = { ...payload };
    delete rest.certificateId;
    return {
      ...rest,
      pdfBase64: Buffer.from(pdf).toString('base64'),
      pdfFilename: `certificate-${certificate.certificateNumber}.pdf`,
    };
  } catch (err) {
    logger.warn({ err, certificateId: payload.certificateId }, 'certificate_pdf_attach_failed');
    return payload;
  }
}

async function deliveryPayload(row) {
  if (row.template === 'ticket') return ticketTokenForPayload(row.payload ?? {});
  if (row.template === 'certificate') return certificatePayloadWithPdf(row.payload ?? {});
  return row.payload ?? {};
}

async function sendWithResend(resend, row) {
  const payload = await deliveryPayload(row);
  const rendered = await renderEmail(row.template, payload);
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

async function sendWithSmtp(row) {
  const payload = await deliveryPayload(row);
  const rendered = await renderEmail(row.template, payload);
  const attachments = (rendered.attachments ?? []).map((attachment) => ({
    filename: attachment.filename,
    content: Buffer.from(attachment.content, 'base64'),
    contentType: attachment.contentType,
    ...(attachment.contentId ? { cid: attachment.contentId } : {}),
  }));
  const info = await getSmtpTransport().sendMail({
    from: senderAddress(),
    to: row.toEmail,
    subject: row.subject,
    html: rendered.html,
    attachments,
  });
  if (info?.rejected?.length) {
    throw new Error(`SMTP rejected recipient(s): ${info.rejected.join(', ')}`);
  }
  return info;
}

/**
 * Process due outbox rows. Intended to be called by the interval worker and by
 * tests directly. Returns counts so callers can log progress.
 */
export async function processOutbox({ limit = 20 } = {}) {
  if (!isEmailConfigured()) {
    return { processed: 0, sent: 0, failed: 0, skipped: true };
  }

  const prisma = getPrisma();
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + OUTBOX_LEASE_MS);
  // Atomically claim due rows. The lease is stored in nextAttemptAt so no extra
  // status/column is required; a crashed worker's rows become claimable again
  // after the lease expires.
  const rows = await prisma.$transaction(async (tx) => {
    const claimed = await tx.$queryRaw`
      SELECT id
      FROM email_outbox
      WHERE status IN ('PENDING', 'FAILED')
        AND attempts < ${MAX_ATTEMPTS}
        AND next_attempt_at <= ${now}
      ORDER BY created_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `;
    const ids = claimed.map((row) => row.id);
    if (ids.length === 0) return [];
    await tx.emailOutbox.updateMany({
      where: { id: { in: ids } },
      data: { nextAttemptAt: leaseUntil },
    });
    return tx.emailOutbox.findMany({
      where: { id: { in: ids } },
      orderBy: [{ createdAt: 'asc' }],
      select: { id: true, template: true, payload: true, toEmail: true, subject: true, attempts: true },
    });
  });

  if (rows.length === 0) return { processed: 0, sent: 0, failed: 0, skipped: false };

  const viaSmtp = useSmtpTransport();
  const resend = viaSmtp ? null : new Resend(env.RESEND_API_KEY);
  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      if (viaSmtp) {
        await sendWithSmtp(row);
      } else {
        await sendWithResend(resend, row);
      }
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

async function loadTicketEmailContext(registrationId) {
  const prisma = getPrisma();
  return prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      userId: true,
      status: true,
      user: { select: { fullName: true, email: true } },
      event: {
        select: {
          id: true,
          title: true,
          startAt: true,
          endAt: true,
          timezone: true,
          venue: true,
          venueRef: { select: { name: true, location: true } },
          department: { select: { name: true, code: true } },
        },
      },
    },
  });
}

async function activeTicketForRegistration(prisma, registration, { issueIfMissing = true } = {}) {
  let ticket = await prisma.ticket.findFirst({
    where: { registrationId: registration.id, status: 'ACTIVE' },
    orderBy: { issuedAt: 'desc' },
    select: { id: true, issuedAt: true, eventId: true, registrationId: true },
  });
  if (!ticket && issueIfMissing) {
    const created = await issueTicket(prisma, registration.id, { actorId: registration.userId });
    ticket = created.ticket;
  }
  return ticket;
}

function ticketEmailPayload(registration, ticket) {
  const event = registration.event;
  return {
    participantName: registration.user.fullName,
    eventTitle: event.title,
    eventDate: event.startAt,
    eventEnd: event.endAt,
    timezone: event.timezone,
    venue: event.venueRef?.name ?? event.venue ?? null,
    venueLocation: event.venueRef?.location ?? null,
    departmentName: event.department ? `${event.department.code} · ${event.department.name}` : null,
    registrationId: registration.id,
    appUrl: env.PUBLIC_APP_URL
      ? `${String(env.PUBLIC_APP_URL).replace(/\/+$/, '')}/dashboard`
      : null,
    // Store a token reference only; the signed QR token is derived at send time
    // so no check-in-capable credential is persisted in the outbox.
    ticketId: ticket.id,
    ticketIssuedAt: ticket.issuedAt,
  };
}

function ticketEmailSubject(registration) {
  return `Your ticket for ${registration.event.title}`;
}

/** Queue the ticket email for a confirmed registration. Safe to call repeatedly. */
export async function queueTicketEmailForRegistration(
  registrationId,
  { force = false, immediate = true } = {},
) {
  try {
    const prisma = getPrisma();
    const registration = await loadTicketEmailContext(registrationId);
    if (!registration || registration.status !== 'CONFIRMED' || !registration.user?.email) {
      return { queued: false };
    }

    const ticket = await activeTicketForRegistration(prisma, registration);
    if (!ticket) return { queued: false };

    return queueEmail({
      dedupeKey: `ticket:${registration.id}`,
      eventId: registration.event.id,
      toEmail: registration.user.email,
      subject: ticketEmailSubject(registration),
      template: 'ticket',
      payload: ticketEmailPayload(registration, ticket),
      force,
      immediate,
    });
  } catch (err) {
    logger.warn({ err, registrationId }, 'ticket_email_queue_failed');
    return { queued: false };
  }
}

/** Force-resend the ticket email and report the outbox status. */
export async function resendTicketEmailForRegistration(registrationId) {
  const queued = await queueTicketEmailForRegistration(registrationId, {
    force: true,
    immediate: false,
  });
  if (!queued.queued) {
    return { ...queued, status: null, providerConfigured: isEmailConfigured() };
  }

  if (isEmailConfigured()) {
    await processOutbox({ limit: 10 }).catch(() => {});
  }

  const prisma = getPrisma();
  const row = await prisma.emailOutbox.findUnique({
    where: { dedupeKey: `ticket:${registrationId}` },
    select: { status: true, sentAt: true, attempts: true, lastError: true },
  });
  return {
    queued: true,
    status: row?.status ?? queued.status,
    sentAt: row?.sentAt ?? null,
    attempts: row?.attempts ?? 0,
    lastError: row?.lastError ? row.lastError.slice(0, 200) : null,
    providerConfigured: isEmailConfigured(),
  };
}

/** Server-rendered preview of the ticket email (inline QR, no token in body). */
export async function previewTicketEmailForRegistration(registrationId) {
  const prisma = getPrisma();
  const registration = await loadTicketEmailContext(registrationId);
  if (!registration) throw new NotFoundError('Registration not found');
  if (registration.status !== 'CONFIRMED') {
    throw new ConflictError(
      'Ticket email is available only after the registration is confirmed',
      'registration_not_confirmed',
    );
  }
  // The preview renders the same fixed token as the app and the sent email.
  const ticket = await activeTicketForRegistration(prisma, registration, { issueIfMissing: false });
  if (!ticket) {
    throw new ConflictError(
      'This registration has no active ticket to preview',
      'ticket_invalid',
    );
  }
  const payload = {
    ...ticketEmailPayload(registration, ticket),
    ticketToken: ticketQrTokenForTicket(ticket),
  };
  const rendered = await renderTicketEmail(payload);
  let html = rendered.html;
  for (const attachment of rendered.attachments ?? []) {
    if (attachment.contentId) {
      html = html.replaceAll(
        `cid:${attachment.contentId}`,
        `data:${attachment.contentType};base64,${attachment.content}`,
      );
    }
  }
  return {
    toEmail: registration.user.email,
    subject: ticketEmailSubject(registration),
    html,
  };
}

/**
 * Queue a certificate-issued email. The outbox stores only a certificate
 * reference; the branded PDF is rendered and attached at delivery time.
 */
export async function queueCertificateEmail(certificate, { immediate = true } = {}) {
  try {
    const verifyUrl = certificateVerifyUrl(certificate.verificationCode);

    return queueEmail({
      dedupeKey: `certificate:${certificate.id}`,
      eventId: certificate.eventId,
      toEmail: certificate.recipientEmail,
      subject: `Your certificate for ${certificate.eventTitle}`,
      template: 'certificate',
      payload: {
        certificateId: certificate.id,
        recipientName: certificate.recipientName,
        eventTitle: certificate.eventTitle,
        certificateNumber: certificate.certificateNumber,
        issuedAt: certificate.issuedAt,
        verifyUrl,
      },
      immediate,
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
