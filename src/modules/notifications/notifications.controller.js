import { success, created, noContent } from '../../utils/response.js';
import * as service from './notifications.read.service.js';
import * as pushService from './push.service.js';

export async function list(req, res) {
  const { data, meta } = await service.listMine(req.auth.userId, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function markRead(req, res) {
  const data = await service.markRead(req.auth.userId, req.validated.params.id);
  return success(res, { message: 'Notification read', data });
}

export async function markAllRead(req, res) {
  await service.markAllRead(req.auth.userId);
  return noContent(res);
}

export async function registerPushToken(req, res) {
  const data = await pushService.registerPushToken(req.auth.userId, req.validated.body);
  return success(res, { message: 'Push token registered', data });
}

export async function unregisterPushToken(req, res) {
  await pushService.unregisterPushToken(req.auth.userId, req.validated.body.token);
  return noContent(res);
}

export async function listAnnouncements(req, res) {
  const data = await service.listAnnouncements(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function createAnnouncement(req, res) {
  const data = await service.createAnnouncement(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Announcement posted', data });
}
