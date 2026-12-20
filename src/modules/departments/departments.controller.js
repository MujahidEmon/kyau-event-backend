import { success, created } from '../../utils/response.js';
import * as service from './departments.service.js';

function actor(req) {
  return { actorId: req.auth?.userId ?? null, ip: req.ip };
}

export async function list(req, res) {
  const { data, meta } = await service.listDepartments(
    req.validated.query,
    req.principal,
    actor(req),
  );
  return success(res, { message: 'OK', data, meta });
}

export async function detail(req, res) {
  const dept = await service.getDepartment(req.validated.params.id, req.principal);
  return success(res, { message: 'OK', data: dept });
}

export async function create(req, res) {
  const dept = await service.createDepartment(req.validated.body, actor(req));
  return created(res, { message: 'Department created', data: dept });
}

export async function update(req, res) {
  const dept = await service.updateDepartment(req.validated.params.id, req.validated.body, actor(req));
  return success(res, { message: 'Department updated', data: dept });
}

export async function updateStatus(req, res) {
  const dept = await service.updateDepartmentStatus(
    req.validated.params.id,
    req.validated.body.status,
    actor(req),
  );
  return success(res, { message: 'Department status updated', data: dept });
}
