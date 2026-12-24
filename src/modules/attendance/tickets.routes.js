import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { success } from '../../utils/response.js';
import * as tickets from './tickets.service.js';
import { queueTicketEmailForRegistration } from '../email/email.service.js';
import { z } from 'zod';

const registrationIdParamsSchema = z.object({ id: z.string().uuid() });
const ticketIdParamsSchema = z.object({ ticketId: z.string().uuid() });

// Mounted under /registrations (owner-facing).
export const registrationTicketRouter = Router();
registrationTicketRouter.use(authenticate());

// TK-01 — view own ticket (fixed signed QR token; same as the ticket email)
registrationTicketRouter.get(
  '/:id/ticket',
  validate({ params: registrationIdParamsSchema }),
  async (req, res) => {
    const data = await tickets.getMyTicket(req.auth.userId, req.validated.params.id);
    return success(res, { message: 'OK', data });
  },
);

// Mounted under /tickets (staff-facing).
export const ticketsRouter = Router();
ticketsRouter.use(authenticate());

// TK-02 — staff reissue
ticketsRouter.post(
  '/:ticketId/reissue',
  validate({ params: ticketIdParamsSchema }),
  policy('event:update', { scope: 'any' }),
  async (req, res) => {
    const data = await tickets.reissueTicket(req.principal, req.validated.params.ticketId, { ip: req.ip });
    // The QR in the earlier email no longer works, so send the new one.
    queueTicketEmailForRegistration(data.registrationId, { force: true }).catch(() => {});
    return success(res, { message: 'Ticket reissued', data });
  },
);
