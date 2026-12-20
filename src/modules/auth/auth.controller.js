import { success, noContent } from '../../utils/response.js';
import * as authService from './auth.service.js';

export async function login(req, res) {
  const result = await authService.login(req.validated.body);
  return success(res, { message: 'Logged in', data: result });
}

export async function refresh(req, res) {
  const result = await authService.refresh(req.validated.body.refreshToken);
  return success(res, { message: 'Token refreshed', data: result });
}

export async function logout(req, res) {
  await authService.logout(req.validated.body?.refreshToken, req.auth.userId);
  return noContent(res);
}

export async function me(req, res) {
  const profile = await authService.getProfile(req.auth.userId);
  return success(res, { message: 'OK', data: profile });
}

export async function changePassword(req, res) {
  await authService.changePassword(req.auth.userId, req.validated.body);
  return noContent(res);
}

export async function register(req, res) {
  const data = await authService.registerSelf(req.validated.body, { ip: req.ip });
  return success(res, {
    status: 201,
    message: 'Registration submitted; an administrator must activate the account',
    data,
  });
}

export async function resetPassword(req, res) {
  await authService.resetPassword(req.validated.body);
  return noContent(res);
}
