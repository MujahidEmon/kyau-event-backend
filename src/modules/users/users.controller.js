import { success, created } from '../../utils/response.js';
import * as service from './users.service.js';

const actor = (req) => ({ actorId: req.auth.userId, ip: req.ip });

export async function me(req, res) {
  const user = await service.getMe(req.auth.userId);
  return success(res, { message: 'OK', data: user });
}

export async function updateMe(req, res) {
  const user = await service.updateMe(req.auth.userId, req.validated.body, actor(req));
  return success(res, { message: 'Profile updated', data: user });
}

export async function list(req, res) {
  const { data, meta } = await service.listUsers(req.validated.query, req.principal);
  return success(res, { message: 'OK', data, meta });
}

export async function detail(req, res) {
  const user = await service.getUser(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data: user });
}

export async function create(req, res) {
  const result = await service.createUser(req.principal, req.validated.body, actor(req));
  return created(res, { message: 'User provisioned; initial password shown once', data: result });
}

export async function update(req, res) {
  const user = await service.updateUser(req.principal, req.validated.params.id, req.validated.body, actor(req));
  return success(res, { message: 'User updated', data: user });
}

export async function updateStatus(req, res) {
  const user = await service.updateUserStatus(req.principal, req.validated.params.id, req.validated.body.status, actor(req));
  return success(res, { message: 'User status updated', data: user });
}

export async function assignRole(req, res) {
  const result = await service.assignRole(req.principal, req.validated.params.id, req.validated.body, actor(req));
  return created(res, { message: 'Role assigned', data: result });
}

export async function revokeRole(req, res) {
  const result = await service.revokeRole(req.principal, req.validated.params.id, req.validated.params.roleId, actor(req));
  return success(res, { message: 'Role revoked', data: result });
}

export async function createPasswordReset(req, res) {
  const result = await service.createPasswordReset(req.principal, req.validated.params.id, actor(req));
  return success(res, { message: 'Password reset token issued; deliver it out of band', data: result });
}

export async function listRoles(req, res) {
  const roles = await service.listUserRoles(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data: roles });
}

export async function myAssignments(req, res) {
  const assignments = await service.listMyAssignments(req.auth.userId);
  return success(res, { message: 'OK', data: assignments });
}

export async function roleCatalog(_req, res) {
  const roles = await service.listRoleCatalog();
  return success(res, { message: 'OK', data: roles });
}
