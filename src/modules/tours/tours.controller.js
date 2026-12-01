import { success, created, noContent } from '../../utils/response.js';
import * as service from './tours.service.js';

export async function get(req, res) {
  const data = await service.getTour(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function upsert(req, res) {
  const data = await service.upsertTour(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return success(res, { message: 'Tour details saved', data });
}

export async function addItem(req, res) {
  const data = await service.addItineraryItem(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Itinerary item added', data });
}

export async function removeItem(req, res) {
  await service.removeItineraryItem(req.principal, req.validated.params.eventId, req.validated.params.itemId, { ip: req.ip });
  return noContent(res);
}

export async function addGroup(req, res) {
  const data = await service.addGroup(req.principal, req.validated.params.eventId, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Tour group added', data });
}

export async function removeGroup(req, res) {
  await service.removeGroup(req.principal, req.validated.params.eventId, req.validated.params.groupId, { ip: req.ip });
  return noContent(res);
}
