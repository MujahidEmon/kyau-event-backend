import { getPrisma } from '../../config/prisma.js';
import { ConflictError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta } from '../../utils/pagination.js';
import { generateOpaqueToken } from '../../utils/crypto.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { queueCertificateEmail } from '../email/email.service.js';
import { renderCertificatePdf } from './certificate-pdf.js';

/**
 * Digital certificates (PROJECT_CONTEXT §5.14).
 *
 * - Eligibility is event-configurable (`minAttendancePercentage`), avoiding a
 *   global D-13 policy.
 * - One ACTIVE certificate per registration (partial unique index); revoke +
 *   reissue preserves history.
 * - The public verification code discloses only recipient, event, date and
 *   status — never payment, contact or identity fields.
 */

function hasEventGrant(principal, eventId, keys) {
  if (principal.isSuperAdmin) return true;
  const g = principal.eventPermissions.get(eventId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

function hasDeptGrant(principal, departmentId, keys) {
  const g = principal.departmentPermissions.get(departmentId);
  return Boolean(g && (keys.some((k) => g.has(k)) || g.has('*')));
}

async function resolveEventAccess(principal, eventId, keys) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, departmentId: true, slug: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  if (
    principal.globalPermissions?.has('*') ||
    keys.some((key) => principal.globalPermissions?.has(key)) ||
    hasEventGrant(principal, eventId, keys) ||
    hasDeptGrant(principal, event.departmentId, keys)
  ) {
    return event;
  }
  throw new NotFoundError('Event not found');
}

function serialise(cert) {
  return {
    id: cert.id,
    registrationId: cert.registrationId,
    eventId: cert.eventId,
    certificateNumber: cert.certificateNumber,
    verificationCode: cert.verificationCode,
    status: cert.status,
    recipientName: cert.recipientName,
    eventTitle: cert.eventTitle,
    issuedAt: cert.issuedAt,
    revokedAt: cert.revokedAt,
    revokedReason: cert.revokedReason,
    reissuedFromId: cert.reissuedFromId,
  };
}

function newCertificateNumber() {
  return `KYAU-${generateOpaqueToken(8).toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export async function getConfig(principal, eventId) {
  const prisma = getPrisma();
  await resolveEventAccess(principal, eventId, ['event:update', 'certificate:issue']);
  const config = await prisma.eventCertificateConfig.findUnique({ where: { eventId } });
  return config ?? { eventId, enabled: false, title: null, bodyTemplate: null, minAttendancePercentage: 0 };
}

export async function upsertConfig(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  await resolveEventAccess(principal, eventId, ['event:update']);

  return prisma.$transaction(async (tx) => {
    const config = await tx.eventCertificateConfig.upsert({
      where: { eventId },
      create: {
        eventId,
        enabled: input.enabled,
        title: input.title,
        bodyTemplate: input.bodyTemplate ?? null,
        minAttendancePercentage: input.minAttendancePercentage,
      },
      update: {
        enabled: input.enabled,
        title: input.title,
        bodyTemplate: input.bodyTemplate ?? null,
        minAttendancePercentage: input.minAttendancePercentage,
      },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'certificate.config.upsert', targetType: 'event', targetId: eventId, after: { enabled: input.enabled, minAttendancePercentage: input.minAttendancePercentage }, ip },
      tx,
    );
    return config;
  });
}

// ---------------------------------------------------------------------------
// Issuance
// ---------------------------------------------------------------------------

async function createCertificateRecord(tx, registration, config, { actorId, reissuedFromId = null }) {
  return tx.certificate.create({
    data: {
      registrationId: registration.id,
      eventId: registration.eventId,
      certificateNumber: newCertificateNumber(),
      verificationCode: generateOpaqueToken(24),
      status: 'ACTIVE',
      recipientName: registration.user.fullName,
      eventTitle: registration.event.title,
      issuedAt: new Date(),
      issuedById: actorId,
      reissuedFromId,
    },
  });
}

async function loadIssuableRegistration(tx, registrationId) {
  const registration = await tx.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      status: true,
      userId: true,
      eventId: true,
      user: { select: { fullName: true, email: true } },
      event: {
        select: {
          id: true,
          title: true,
          departmentId: true,
          slug: true,
          attendanceMandatory: true,
        },
      },
      attendance: { select: { id: true } },
    },
  });
  if (!registration) throw new NotFoundError('Registration not found');
  return registration;
}

/**
 * The single certificate-eligibility predicate.
 *
 * Event-wide attendance is binary in this MVP: attended → 100%, otherwise 0%.
 * `attendanceMandatory` is an independent requirement even when the percentage
 * threshold is 0.
 */
function certificateEligibility(registration, config) {
  if (!config || !config.enabled) {
    return { eligible: false, code: 'certificate_disabled', message: 'Certificates are not enabled for this event' };
  }
  if (registration.status !== 'CONFIRMED') {
    return { eligible: false, code: 'registration_not_confirmed', message: 'Certificates are issued only for confirmed registrations' };
  }
  if (registration.event?.attendanceMandatory && !registration.attendance) {
    return { eligible: false, code: 'attendance_required', message: 'Attendance is mandatory for this certificate' };
  }
  const attendancePercentage = registration.attendance ? 100 : 0;
  if (attendancePercentage < (config.minAttendancePercentage ?? 0)) {
    return { eligible: false, code: 'not_eligible', message: 'Participant does not meet the certificate eligibility rules' };
  }
  return { eligible: true };
}

function throwIneligible(eligibility) {
  if (eligibility.code === 'certificate_disabled' || eligibility.code === 'registration_not_confirmed') {
    throw new ConflictError(eligibility.message, eligibility.code);
  }
  throw new UnprocessableError(eligibility.message, eligibility.code);
}

export async function issueForRegistration(principal, registrationId, { ip } = {}) {
  const prisma = getPrisma();

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const registration = await loadIssuableRegistration(tx, registrationId);
      await resolveEventAccess(principal, registration.eventId, ['certificate:issue']);

      const config = await tx.eventCertificateConfig.findUnique({ where: { eventId: registration.eventId } });
      const eligibility = certificateEligibility(registration, config);
      if (!eligibility.eligible) throwIneligible(eligibility);

      const existing = await tx.certificate.findFirst({
        where: { registrationId, status: 'ACTIVE' },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictError('An active certificate already exists for this registration', 'certificate_already_issued');
      }

      const certificate = await createCertificateRecord(tx, registration, config, { actorId: principal.userId });
      await recordAudit(
        { actorId: principal.userId, action: 'certificate.issue', targetType: 'registration', targetId: registrationId, after: { certificateId: certificate.id, certificateNumber: certificate.certificateNumber }, ip },
        tx,
      );
      return { certificate, recipientEmail: registration.user.email };
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('An active certificate already exists for this registration', 'certificate_already_issued');
    }
    throw err;
  }

  queueCertificateEmail({ ...result.certificate, recipientEmail: result.recipientEmail }).catch(() => {});
  return serialise(result.certificate);
}

export async function listForEvent(principal, eventId, query) {
  const prisma = getPrisma();
  await resolveEventAccess(principal, eventId, ['certificate:issue']);

  const { page, limit, skip, take } = getPagination(query);
  const where = { eventId };
  if (query.status) where.status = query.status;

  const [total, rows] = await prisma.$transaction([
    prisma.certificate.count({ where }),
    prisma.certificate.findMany({
      where,
      orderBy: [{ issuedAt: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        registrationId: true,
        eventId: true,
        certificateNumber: true,
        verificationCode: true,
        status: true,
        recipientName: true,
        eventTitle: true,
        issuedAt: true,
        revokedAt: true,
        revokedReason: true,
        reissuedFromId: true,
      },
    }),
  ]);
  return { data: rows.map(serialise), meta: buildPaginationMeta({ page, limit, total }) };
}

/**
 * Eligible participants for an event's certificate (confirmed registration +
 * attendance rules). Already-issued participants are included with a flag so
 * the client can show the full roster.
 */
export async function listEligibleParticipants(principal, eventId, query) {
  const prisma = getPrisma();
  await resolveEventAccess(principal, eventId, ['certificate:issue']);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, attendanceMandatory: true },
  });
  const config = await prisma.eventCertificateConfig.findUnique({ where: { eventId } });
  if (!config || !config.enabled) {
    return {
      data: [],
      meta: buildPaginationMeta({ page: 1, limit: 0, total: 0 }),
      reason: 'certificate_disabled',
    };
  }

  const { page, limit, skip, take } = getPagination(query);
  const requiresAttendance = Boolean(event?.attendanceMandatory) || config.minAttendancePercentage > 0;
  const where = {
    eventId,
    status: 'CONFIRMED',
    ...(requiresAttendance ? { attendance: { isNot: null } } : {}),
  };

  const [total, rows] = await prisma.$transaction([
    prisma.registration.count({ where }),
    prisma.registration.findMany({
      where,
      orderBy: [{ registeredAt: 'asc' }],
      skip,
      take,
      select: {
        id: true,
        userId: true,
        user: { select: { fullName: true } },
        attendance: { select: { id: true, checkedInAt: true } },
      },
    }),
  ]);

  const ids = rows.map((r) => r.id);
  const existing = ids.length
    ? await prisma.certificate.findMany({
        where: { registrationId: { in: ids }, status: 'ACTIVE' },
        select: { registrationId: true },
      })
    : [];
  const issued = new Set(existing.map((c) => c.registrationId));

  return {
    data: rows.map((row) => ({
      registrationId: row.id,
      userId: row.userId,
      recipientName: row.user.fullName,
      attendanceCheckedInAt: row.attendance?.checkedInAt ?? null,
      eligible: true,
      alreadyIssued: issued.has(row.id),
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}

/** Issue certificates for every eligible participant that does not already have one. */
export async function bulkIssue(principal, eventId, { ip } = {}) {
  const prisma = getPrisma();
  await resolveEventAccess(principal, eventId, ['certificate:issue']);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, attendanceMandatory: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  const config = await prisma.eventCertificateConfig.findUnique({ where: { eventId } });
  if (!config || !config.enabled) {
    throw new ConflictError('Certificates are not enabled for this event', 'certificate_disabled');
  }

  const requiresAttendance = event.attendanceMandatory || config.minAttendancePercentage > 0;
  const where = {
    eventId,
    status: 'CONFIRMED',
    ...(requiresAttendance ? { attendance: { isNot: null } } : {}),
  };

  const registrations = await prisma.registration.findMany({
    where,
    select: {
      id: true,
      userId: true,
      status: true,
      eventId: true,
      user: { select: { fullName: true, email: true } },
      event: { select: { id: true, title: true, departmentId: true, slug: true } },
      attendance: { select: { id: true } },
    },
  });

  const existing = await prisma.certificate.findMany({
    // Revoked certificates require an explicit reissue; bulk issuance must not
    // silently recreate them.
    where: { eventId, status: { in: ['ACTIVE', 'REVOKED'] } },
    select: { registrationId: true },
  });
  const issued = new Set(existing.map((c) => c.registrationId));
  const pending = registrations.filter((r) => !issued.has(r.id));

  const created = [];
  for (const registration of pending) {
    const eligibility = certificateEligibility(registration, config);
    if (!eligibility.eligible) continue;
    try {
      const certificate = await prisma.$transaction((tx) =>
        createCertificateRecord(tx, registration, config, { actorId: principal.userId }),
      );
      created.push({ certificate, recipientEmail: registration.user.email });
    } catch (err) {
      // A concurrent issuance can win the partial unique index; treat as skipped.
      if (err?.code !== 'P2002') throw err;
    }
  }

  await recordAudit(
    {
      actorId: principal.userId,
      action: 'certificate.bulk_issue',
      targetType: 'event',
      targetId: eventId,
      after: {
        eligible: registrations.length,
        issued: created.length,
        skipped: registrations.length - created.length,
      },
      ip,
    },
    prisma,
  );

  for (const item of created) {
    queueCertificateEmail({ ...item.certificate, recipientEmail: item.recipientEmail }).catch(() => {});
  }

  return {
    totalEligible: registrations.length,
    issued: created.length,
    skipped: registrations.length - created.length,
    certificates: created.map((item) => serialise(item.certificate)),
  };
}

async function assertCertificateAccess(principal, certificate) {
  const prisma = getPrisma();
  if (principal.userId === certificate.registration.userId) return;
  if (principal.isSuperAdmin) return;
  if (
    principal.globalPermissions?.has('*') ||
    principal.globalPermissions?.has('certificate:issue') ||
    principal.globalPermissions?.has('report:read_any')
  ) {
    return;
  }
  const event = await prisma.event.findUnique({
    where: { id: certificate.eventId },
    select: { departmentId: true },
  });
  if (hasEventGrant(principal, certificate.eventId, ['certificate:issue', 'report:read_assigned'])) return;
  if (event && hasDeptGrant(principal, event.departmentId, ['certificate:issue', 'report:read_dept'])) return;
  // 404 so another participant's certificate is not disclosed.
  throw new NotFoundError('Certificate not found');
}

export async function getForRegistration(principal, registrationId) {
  const prisma = getPrisma();
  const certificate = await prisma.certificate.findFirst({
    where: { registrationId },
    orderBy: [{ status: 'asc' }, { issuedAt: 'desc' }],
    select: {
      id: true,
      registrationId: true,
      eventId: true,
      certificateNumber: true,
      verificationCode: true,
      status: true,
      recipientName: true,
      eventTitle: true,
      issuedAt: true,
      revokedAt: true,
      revokedReason: true,
      reissuedFromId: true,
      registration: { select: { userId: true } },
    },
  });
  if (!certificate) throw new NotFoundError('Certificate not found');
  await assertCertificateAccess(principal, certificate);
  return serialise(certificate);
}

export async function revoke(principal, certificateId, { reason }, { ip } = {}) {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    const certificate = await tx.certificate.findUnique({
      where: { id: certificateId },
      select: { id: true, eventId: true, status: true },
    });
    if (!certificate) throw new NotFoundError('Certificate not found');
    await resolveEventAccess(principal, certificate.eventId, ['certificate:revoke']);

    if (certificate.status === 'REVOKED') {
      throw new ConflictError('Certificate is already revoked', 'certificate_revoked');
    }

    const updated = await tx.certificate.update({
      where: { id: certificateId },
      data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: reason },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'certificate.revoke', targetType: 'certificate', targetId: certificateId, before: { status: 'ACTIVE' }, after: { status: 'REVOKED', reason }, ip },
      tx,
    );
    return updated;
  });

  return serialise(result);
}

export async function reissue(principal, certificateId, { ip } = {}) {
  const prisma = getPrisma();

  const result = await prisma.$transaction(async (tx) => {
    const old = await tx.certificate.findUnique({
      where: { id: certificateId },
      select: { id: true, eventId: true, registrationId: true, status: true },
    });
    if (!old) throw new NotFoundError('Certificate not found');
    await resolveEventAccess(principal, old.eventId, ['certificate:issue']);

    const registration = await loadIssuableRegistration(tx, old.registrationId);
    const config = await tx.eventCertificateConfig.findUnique({ where: { eventId: old.eventId } });
    const eligibility = certificateEligibility(registration, config);
    if (!eligibility.eligible) throwIneligible(eligibility);

    if (old.status === 'ACTIVE') {
      await tx.certificate.update({
        where: { id: old.id },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'Reissued' },
      });
    }

    const created = await createCertificateRecord(tx, registration, config, {
      actorId: principal.userId,
      reissuedFromId: old.id,
    });
    await recordAudit(
      { actorId: principal.userId, action: 'certificate.reissue', targetType: 'certificate', targetId: created.id, before: { certificateId: old.id }, after: { certificateNumber: created.certificateNumber }, ip },
      tx,
    );
    return { created, recipientEmail: registration.user.email };
  });

  queueCertificateEmail({ ...result.created, recipientEmail: result.recipientEmail }).catch(() => {});
  return serialise(result.created);
}

// ---------------------------------------------------------------------------
// Public verification + download
// ---------------------------------------------------------------------------

export async function verifyPublic(code) {
  const prisma = getPrisma();
  const certificate = await prisma.certificate.findUnique({
    where: { verificationCode: code },
    select: {
      certificateNumber: true,
      status: true,
      recipientName: true,
      eventTitle: true,
      issuedAt: true,
      revokedAt: true,
    },
  });
  if (!certificate) throw new NotFoundError('Certificate not found');

  return {
    valid: certificate.status === 'ACTIVE',
    status: certificate.status,
    certificateNumber: certificate.certificateNumber,
    recipientName: certificate.recipientName,
    eventTitle: certificate.eventTitle,
    issuedAt: certificate.issuedAt,
    revokedAt: certificate.revokedAt,
  };
}

export async function download(principal, certificateId) {
  const prisma = getPrisma();
  const certificate = await prisma.certificate.findUnique({
    where: { id: certificateId },
    select: {
      id: true,
      eventId: true,
      certificateNumber: true,
      verificationCode: true,
      status: true,
      recipientName: true,
      eventTitle: true,
      issuedAt: true,
      registration: { select: { userId: true } },
      event: { select: { certificateConfig: { select: { title: true, bodyTemplate: true } } } },
    },
  });
  if (!certificate) throw new NotFoundError('Certificate not found');
  await assertCertificateAccess(principal, certificate);

  if (certificate.status !== 'ACTIVE') {
    throw new ConflictError(
      'This certificate has been revoked and can no longer be downloaded',
      'certificate_revoked',
    );
  }

  const pdf = await renderCertificatePdf({
    title: certificate.event?.certificateConfig?.title || 'Certificate of Participation',
    body: certificate.event?.certificateConfig?.bodyTemplate || '',
    recipientName: certificate.recipientName,
    eventTitle: certificate.eventTitle,
    certificateNumber: certificate.certificateNumber,
    issuedAt: certificate.issuedAt,
    verificationCode: certificate.verificationCode,
  });

  return { pdf, filename: `certificate-${certificate.certificateNumber}.pdf` };
}
