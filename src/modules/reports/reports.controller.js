import { success } from '../../utils/response.js';
import { sendCsv, safeFilename } from '../../utils/csv.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import * as service from './reports.service.js';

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
  // Use a large page size to export the full authorized set in one file, but
  // still bounded so a huge event cannot exhaust memory.
  const { data } = await service.participantList(req.principal, eventId, {
    page: 1,
    limit: 10000,
    status: req.validated.query.status,
  });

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
    after: { report: 'participants', rows: rows.length, fields: headers },
    ip: req.ip,
  });

  return sendCsv(res, safeFilename(`participants-${eventId}.csv`), headers, rows);
}
