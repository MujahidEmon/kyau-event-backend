import { success, created, noContent } from '../../utils/response.js';
import * as service from './sessions.service.js';

export async function listSessions(req, res) {
  const data = await service.listSessions(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function createSession(req, res) {
  const data = await service.createSession(
    req.principal,
    req.validated.params.eventId,
    req.validated.body,
    { ip: req.ip },
  );
  return created(res, { message: 'Session created', data });
}

export async function updateSession(req, res) {
  const data = await service.updateSession(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.sessionId,
    req.validated.body,
    { ip: req.ip },
  );
  return success(res, { message: 'Session updated', data });
}

export async function deleteSession(req, res) {
  await service.deleteSession(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.sessionId,
    { ip: req.ip },
  );
  return noContent(res);
}

export async function listSpeakers(req, res) {
  const data = await service.listSpeakers(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function addSpeaker(req, res) {
  const data = await service.addSpeaker(
    req.principal,
    req.validated.params.eventId,
    req.validated.body,
    { ip: req.ip },
  );
  return created(res, { message: 'Speaker added', data });
}

export async function updateSpeaker(req, res) {
  const data = await service.updateSpeaker(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.speakerId,
    req.validated.body,
    { ip: req.ip },
  );
  return success(res, { message: 'Speaker updated', data });
}

export async function removeSpeaker(req, res) {
  await service.removeSpeaker(
    req.principal,
    req.validated.params.eventId,
    req.validated.params.speakerId,
    { ip: req.ip },
  );
  return noContent(res);
}
