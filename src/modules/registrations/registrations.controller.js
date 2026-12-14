import { success, created, noContent } from '../../utils/response.js';
import * as service from './registrations.service.js';

export async function register(req, res) {
  const registration = await service.register(req.auth.userId, req.validated.params.eventId, req.validated.body);
  return created(res, { message: 'Registration submitted', data: registration });
}

export async function listMine(req, res) {
  const { data, meta } = await service.getMyRegistrations(req.auth.userId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function detail(req, res) {
  const registration = await service.getRegistration(req.validated.params.id, req.principal);
  return success(res, { message: 'OK', data: registration });
}

export async function listForEvent(req, res) {
  const { data, meta } = await service.listEventRegistrations(req.principal, req.validated.params.eventId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function statusHistory(req, res) {
  const { data, meta } = await service.getStatusHistory(req.principal, req.validated.params.id, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function approve(req, res) {
  const registration = await service.reviewRegistration(req.principal, req.validated.params.id, 'approve', { ip: req.ip });
  return success(res, { message: 'Registration approved', data: registration });
}

export async function reject(req, res) {
  const registration = await service.reviewRegistration(req.principal, req.validated.params.id, 'reject', {
    reason: req.validated.body.reason,
    ip: req.ip,
  });
  return success(res, { message: 'Registration rejected', data: registration });
}

export async function waitlist(req, res) {
  const registration = await service.waitlistRegistration(req.principal, req.validated.params.id, { ip: req.ip });
  return success(res, { message: 'Registration waitlisted', data: registration });
}

export async function cancel(req, res) {
  const registration = await service.cancelRegistration(req.auth.userId, req.validated.params.id, req.validated.body ?? {});
  return success(res, { message: 'Registration cancelled', data: registration });
}

// Form fields
export async function listFormFields(req, res) {
  const data = await service.listFormFields(req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function createFormField(req, res) {
  const field = await service.createFormField(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Form field created', data: field });
}

export async function updateFormField(req, res) {
  const field = await service.updateFormField(req.principal, req.validated.params.eventId, req.validated.params.fieldId, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Form field updated', data: field });
}

export async function deleteFormField(req, res) {
  await service.deleteFormField(req.principal, req.validated.params.eventId, req.validated.params.fieldId);
  return noContent(res);
}
