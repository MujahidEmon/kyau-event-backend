import { success, created } from '../../utils/response.js';
import * as service from './assignments.service.js';

export async function list(req, res) {
  const data = await service.listAssignments(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function history(req, res) {
  const { data, meta } = await service.listAssignmentHistory(
    req.principal,
    req.validated.params.eventId,
    req.validated.query,
  );
  return success(res, { message: 'OK', data, meta });
}

export async function create(req, res) {
  const data = await service.createAssignment(
    req.principal,
    req.validated.params.eventId,
    req.validated.body,
    { ip: req.ip },
  );
  return created(res, { message: 'Assignment created', data });
}

export async function update(req, res) {
  const data = await service.updateAssignment(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.assignmentId,
    req.validated.body,
    { ip: req.ip },
  );
  return success(res, { message: 'Assignment updated', data });
}

export async function remove(req, res) {
  await service.removeAssignment(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.assignmentId,
    { ip: req.ip },
  );
  return res.status(204).end();
}

export async function assignableUsers(req, res) {
  const { data, meta } = await service.listAssignableUsers(
    req.principal,
    req.validated.params.eventId,
    req.validated.query,
  );
  return success(res, { message: 'OK', data, meta });
}

export async function listRoles(req, res) {
  const data = await service.listCustomRoles(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function createRole(req, res) {
  const data = await service.createCustomRole(
    req.principal,
    req.validated.params.eventId,
    req.validated.body,
    { ip: req.ip },
  );
  return created(res, { message: 'Custom role created', data });
}

export async function deleteRole(req, res) {
  await service.deleteCustomRole(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.roleId,
    { ip: req.ip },
  );
  return res.status(204).end();
}
