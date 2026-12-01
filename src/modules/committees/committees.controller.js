import { success, created, noContent } from '../../utils/response.js';
import * as service from './committees.service.js';

export async function listForEvent(req, res) {
  const { data, meta } = await service.listCommittees(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data, meta });
}

export async function create(req, res) {
  const data = await service.createCommittee(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Committee created', data });
}

export async function detail(req, res) {
  const data = await service.getCommittee(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}

export async function update(req, res) {
  const data = await service.updateCommittee(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Committee updated', data });
}

export async function remove(req, res) {
  await service.deleteCommittee(req.principal, req.validated.params.id, { ip: req.ip });
  return noContent(res);
}

export async function addMember(req, res) {
  const data = await service.addMember(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Member added', data });
}

export async function removeMember(req, res) {
  await service.removeMember(req.principal, req.validated.params.id, req.validated.params.userId, { ip: req.ip });
  return noContent(res);
}

export async function myCommittees(req, res) {
  const { data, meta } = await service.listMyCommittees(req.principal, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function listTasks(req, res) {
  const { data, meta } = await service.listTasks(req.principal, req.validated.params.id, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function createTask(req, res) {
  const data = await service.createTask(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Task created', data });
}

export async function updateTask(req, res) {
  const data = await service.updateTask(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Task updated', data });
}

export async function deleteTask(req, res) {
  await service.deleteTask(req.principal, req.validated.params.id, { ip: req.ip });
  return noContent(res);
}
