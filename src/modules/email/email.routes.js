import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { eventIdParamsSchema, listDeliveriesQuerySchema } from './email.validation.js';
import * as controller from './email.controller.js';

// Mounted under /events.
export const eventEmailsRouter = Router();
eventEmailsRouter.use(authenticate());

eventEmailsRouter.get(
  '/:eventId/email-deliveries',
  validate({ params: eventIdParamsSchema, query: listDeliveriesQuerySchema }),
  policy('report:read_assigned', { scope: 'any' }),
  controller.listDeliveries,
);
