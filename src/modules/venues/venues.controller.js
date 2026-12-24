import { success, created } from '../../utils/response.js';
import * as service from './venues.service.js';

const actorIp = (req) => ({ ip: req.ip });

// ---------------------------------------------------------------- Venues

export async function listVenues(req, res) {
  const { data, meta } = await service.listVenues(req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function venueDetail(req, res) {
  const venue = await service.getVenue(req.validated.params.id);
  return success(res, { message: 'OK', data: venue });
}

export async function venueSchedule(req, res) {
  const { from, to } = req.validated.query ?? {};
  const data = await service.getVenueSchedule(req.validated.params.id, { from: from ?? new Date(), to }, req.principal);
  return success(res, { message: 'OK', data });
}

export async function availability(req, res) {
  const { venueId, from, to } = req.validated.query;
  const data = await service.checkAvailability(venueId, from, to);
  return success(res, { message: 'OK', data });
}

export async function createVenue(req, res) {
  const venue = await service.createVenue(req.principal, req.validated.body, actorIp(req));
  return created(res, { message: 'Venue created', data: venue });
}

export async function updateVenue(req, res) {
  const venue = await service.updateVenue(req.principal, req.validated.params.id, req.validated.body, actorIp(req));
  return success(res, { message: 'Venue updated', data: venue });
}

export async function deactivateVenue(req, res) {
  const venue = await service.deactivateVenue(req.principal, req.validated.params.id, actorIp(req));
  return success(res, { message: 'Venue deactivated', data: venue });
}

// ----------------------------------------------------------- Allocations

export async function listEventAllocations(req, res) {
  const data = await service.listEventAllocations(req.principal, req.validated.params.eventId);
  return success(res, { message: 'OK', data });
}

export async function listAllocations(req, res) {
  const { data, meta } = await service.listAllocations(req.principal, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function createAllocation(req, res) {
  const data = await service.createAllocation(
    req.principal,
    req.validated.params.eventId,
    req.validated.body,
    actorIp(req),
  );
  return created(res, { message: 'Venue request submitted', data });
}

export async function approveAllocation(req, res) {
  const data = await service.reviewAllocation(
    req.principal,
    req.validated.params.allocationId,
    'approve',
    req.validated.body,
    actorIp(req),
  );
  return success(res, { message: 'Venue request approved', data });
}

export async function rejectAllocation(req, res) {
  const data = await service.reviewAllocation(
    req.principal,
    req.validated.params.allocationId,
    'reject',
    req.validated.body,
    actorIp(req),
  );
  return success(res, { message: 'Venue request rejected', data });
}

export async function cancelAllocation(req, res) {
  const data = await service.cancelAllocation(
    req.principal,
    req.validated.params.allocationId,
    req.validated.body,
    actorIp(req),
  );
  return success(res, { message: 'Venue request cancelled', data });
}
