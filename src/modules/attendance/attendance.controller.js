import { success, created } from '../../utils/response.js';
import * as service from './attendance.service.js';

export async function qrCheckin(req, res) {
  const data = await service.checkInWithQr(req.principal, req.validated.params.eventId, req.validated.body.token, { ip: req.ip });
  return success(res, { message: 'Checked in', data });
}

export async function manualCheckin(req, res) {
  const data = await service.checkInManually(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Checked in (manual)', data });
}

export async function listAttendance(req, res) {
  const { data, meta } = await service.listEventAttendance(req.principal, req.validated.params.eventId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function lookupParticipants(req, res) {
  const data = await service.lookupManualCheckinParticipants(
    req.principal,
    req.validated.params.eventId,
    req.validated.query,
  );
  return success(res, { message: 'OK', data });
}

export async function correct(req, res) {
  const data = await service.correctAttendance(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Attendance corrected', data });
}

export async function myAttendance(req, res) {
  const { data, meta } = await service.getMyAttendance(req.auth.userId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}
