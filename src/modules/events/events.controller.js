import { success, created } from '../../utils/response.js';
import * as service from './events.service.js';

const actorIp = (req) => ({ ip: req.ip });

export async function listPublic(req, res) {
  const { data, meta } = await service.listPublicEvents(req.validated.query, req.principal ?? null);
  return success(res, { message: 'OK', data, meta });
}

export async function listManaged(req, res) {
  const { data, meta } = await service.listManagedEvents(req.validated.query, req.principal);
  return success(res, { message: 'OK', data, meta });
}

export async function detail(req, res) {
  const event = await service.getEvent(req.validated.params.id, req.principal ?? { isSuperAdmin: false, globalPermissions: new Set(), departmentPermissions: new Map(), eventPermissions: new Map() });
  return success(res, { message: 'OK', data: event });
}

export async function statusHistory(req, res) {
  const { data, meta } = await service.getStatusHistory(req.validated.params.id, req.principal, req.validated.query);
  return success(res, { message: 'OK', data, meta });
}

export async function create(req, res) {
  const event = await service.createEvent(req.principal, req.validated.body, actorIp(req));
  return created(res, { message: 'Event created', data: event });
}

export async function update(req, res) {
  const event = await service.updateEvent(req.principal, req.validated.params.id, req.validated.body, actorIp(req));
  return success(res, { message: 'Event updated', data: event });
}

function transition(action) {
  return async (req, res) => {
    const reason = req.validated.body?.reason ?? req.validated.body?.note ?? null;
    const event = await service.transitionEvent(req.principal, req.validated.params.id, action, {
      reason,
      ip: req.ip,
    });
    return success(res, { message: `Event ${action}`, data: event });
  };
}

export const submit = transition('submit');
export const hodApprove = transition('hod_approve');
export const hodReject = transition('hod_reject');
export const approve = transition('approve');
export const reject = transition('reject');
export const publish = transition('publish');
export const cancel = transition('cancel');
export const complete = transition('complete');
export const archive = transition('archive');

export async function updateRegistrationWindow(req, res) {
  const event = await service.updateRegistrationWindow(
    req.principal,
    req.validated.params.id,
    req.validated.body,
    actorIp(req),
  );
  return success(res, { message: 'Registration window updated', data: event });
}
