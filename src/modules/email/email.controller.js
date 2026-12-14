import { success } from '../../utils/response.js';
import * as service from './email.service.js';

export async function listDeliveries(req, res) {
  const { data, meta } = await service.listEventDeliveries(
    req.principal,
    req.validated.params.eventId,
    req.validated.query,
  );
  return success(res, { message: 'OK', data, meta });
}
