import { success, created } from '../../utils/response.js';
import * as service from './feedback.service.js';

export async function getForm(req, res) {
  const data = await service.getForm(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function upsertForm(req, res) {
  const data = await service.upsertForm(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Feedback form saved', data });
}

export async function submit(req, res) {
  const data = await service.submitFeedback(req.auth.userId, req.validated.params.eventId, req.validated.body);
  return created(res, { message: 'Feedback submitted', data });
}

export async function summary(req, res) {
  const data = await service.summary(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}
