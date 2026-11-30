import { success, created, noContent } from '../../utils/response.js';
import * as service from './payments.service.js';

export async function getConfig(req, res) {
  const data = await service.getPaymentConfig(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function putConfig(req, res) {
  const data = await service.putPaymentConfig(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Payment configuration saved', data });
}

export async function upsertMethodAccount(req, res) {
  const data = await service.upsertMethodAccount(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Receiver account saved', data });
}

export async function deleteMethodAccount(req, res) {
  await service.deleteMethodAccount(req.principal, req.validated.params.configId, req.validated.params.accountId, { ip: req.ip });
  return noContent(res);
}

export async function submit(req, res) {
  const data = await service.submitPayment(req.auth.userId, req.validated.params.id, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Payment submitted for manual review', data });
}

export async function listForRegistration(req, res) {
  const data = await service.listSubmissionsForRegistration(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}

export async function listForEvent(req, res) {
  const { data, meta } = await service.listEventSubmissions(req.principal, req.validated.params.eventId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function detail(req, res) {
  const data = await service.getSubmission(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}

export async function proof(req, res) {
  const data = await service.getProofForSubmission(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}
