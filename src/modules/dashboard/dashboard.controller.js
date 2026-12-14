import { success } from '../../utils/response.js';
import * as service from './dashboard.service.js';

export async function overview(req, res) {
  const data = await service.overview(req.principal);
  return success(res, { message: 'OK', data });
}

export async function departmentSummary(req, res) {
  const data = await service.departmentSummary(req.principal, req.validated.params.departmentId);
  return success(res, { message: 'OK', data });
}

export async function institutionSummary(req, res) {
  const data = await service.institutionSummary(req.principal);
  return success(res, { message: 'OK', data });
}
