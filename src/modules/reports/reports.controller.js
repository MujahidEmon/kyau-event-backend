import { success } from '../../utils/response.js';
import { sendCsv, safeFilename } from '../../utils/csv.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import * as service from './reports.service.js';
import { buildReportPdf } from './reports.pdf.service.js';
import * as dashboard from '../dashboard/dashboard.service.js';

// ---------------------------------------------------------------------------
// Department / institution roll-ups (PROJECT_CONTEXT §5.13, §5.17)
// ---------------------------------------------------------------------------

export async function departmentSummary(req, res) {
  const data = await dashboard.departmentSummary(req.principal, req.validated.params.departmentId);
  return success(res, { message: 'OK', data });
}

export async function institutionSummary(req, res) {
  const data = await dashboard.institutionSummary(req.principal);
  return success(res, { message: 'OK', data });
}

// ---------------------------------------------------------------------------
// JSON summaries
// ---------------------------------------------------------------------------

export async function registrationSummary(req, res) {
  const data = await service.registrationSummary(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function paymentSummary(req, res) {
  const data = await service.paymentSummary(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function attendanceSummary(req, res) {
  const data = await service.attendanceSummary(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function committeeTaskSummary(req, res) {
  const data = await service.committeeTaskSummary(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

// ---------------------------------------------------------------------------
// Participant list (JSON + CSV)
// ---------------------------------------------------------------------------

export async function participants(req, res) {
  const { data, meta } = await service.participantList(req.principal, req.validated.params.eventId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

/** PDF download of one report. Audited like the CSV export. */
export function reportPdf(kind) {
  return async (req, res) => {
    const { eventId } = req.validated.params;
    const { pdf, filename, rows, total } = await buildReportPdf(req.principal, eventId, kind);
    await recordAudit({
      actorId: req.auth.userId,
      action: 'report.export',
      targetType: 'event',
      targetId: eventId,
      after: { report: kind, format: 'pdf', rows, total },
      ip: req.ip,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(filename)}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(pdf);
  };
}

/**
 * CSV export of the authorized participant list.
 *
 * - Same permission check as the JSON endpoint.
 * - Only approved fields (no payment references, proofs, phone, email).
 * - Every cell is formula-injection sanitized by the CSV helper.
 * - Exports are audited.
 */
export async function participantsCsv(req, res) {
  const { eventId } = req.validated.params;
  const EXPORT_CAP = 10000;
  // Bounded so a huge event cannot exhaust memory. If the cap is hit the export
  // is marked truncated so the client is never silently given a partial file.
  const { data, meta } = await service.participantList(req.principal, eventId, {
    page: 1,
    limit: EXPORT_CAP,
    status: req.validated.query.status,
    paymentStatus: req.validated.query.paymentStatus,
    q: req.validated.query.q,
  }, { maxLimit: EXPORT_CAP, exporting: true });

  const truncated = meta.total > data.length;

  const headers = ['Student Name', 'Student ID', 'Registration Status', 'Payment Status', 'Registered At'];
  const rows = data.map((p) => [
    p.studentName,
    p.studentId ?? '',
    p.status,
    p.paymentStatus,
    p.registeredAt instanceof Date ? p.registeredAt.toISOString() : p.registeredAt,
  ]);

  await recordAudit({
    actorId: req.auth.userId,
    action: 'report.export',
    targetType: 'event',
    targetId: eventId,
    after: { report: 'participants', rows: rows.length, total: meta.total, truncated, fields: headers },
    ip: req.ip,
  });

  // Signal truncation explicitly, before the body is sent.
  res.setHeader('X-Export-Row-Limit', String(EXPORT_CAP));
  res.setHeader('X-Export-Total-Rows', String(meta.total));
  res.setHeader('X-Export-Truncated', truncated ? 'true' : 'false');

  return sendCsv(res, safeFilename(`participants-${eventId}.csv`), headers, rows);
}
