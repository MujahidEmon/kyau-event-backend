import { success, created } from '../../utils/response.js';
import * as service from './certificates.service.js';

export async function getConfig(req, res) {
  const data = await service.getConfig(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function upsertConfig(req, res) {
  const data = await service.upsertConfig(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Certificate configuration saved', data });
}

export async function listForEvent(req, res) {
  const { data, meta } = await service.listForEvent(req.principal, req.validated.params.eventId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function issue(req, res) {
  const data = await service.issueForRegistration(req.principal, req.validated.params.id, { ip: req.ip });
  return created(res, { message: 'Certificate issued', data });
}

export async function listEligible(req, res) {
  const { data, meta, reason } = await service.listEligibleParticipants(
    req.principal,
    req.validated.params.eventId,
    req.validated.query,
  );
  return success(res, {
    message: reason ? 'Certificates are not enabled for this event' : 'OK',
    data,
    meta,
  });
}

export async function bulkIssue(req, res) {
  const data = await service.bulkIssue(req.principal, req.validated.params.eventId, { ip: req.ip });
  return created(res, { message: 'Bulk certificate issuance completed', data });
}

export async function getForRegistration(req, res) {
  const data = await service.getForRegistration(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}

export async function revoke(req, res) {
  const data = await service.revoke(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Certificate revoked', data });
}

export async function reissue(req, res) {
  const data = await service.reissue(req.principal, req.validated.params.id, { ip: req.ip });
  return created(res, { message: 'Certificate reissued', data });
}

export async function verify(req, res) {
  const data = await service.verifyPublic(req.validated.params.code);
  return success(res, { message: 'OK', data });
}

export async function download(req, res) {
  const { pdf, filename } = await service.download(req.principal, req.validated.params.id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.status(200).send(pdf);
}
