import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  upsertTourSchema,
  itineraryItemSchema,
  tourGroupSchema,
  eventIdParamsSchema,
  itemIdParamsSchema,
  groupIdParamsSchema,
} from './tours.validation.js';
import * as controller from './tours.controller.js';

// Mounted under /events — tour data is an extension of the event.
export const eventToursRouter = Router();
eventToursRouter.use(authenticate());

eventToursRouter.get(
  '/:eventId/tour',
  validate({ params: eventIdParamsSchema }),
  policy(['event:read_dept', 'event:read_assigned', 'event:read_public'], { mode: 'any', scope: 'any' }),
  controller.get,
);

eventToursRouter.put(
  '/:eventId/tour',
  validate({ params: eventIdParamsSchema, body: upsertTourSchema }),
  policy('event:update', { scope: 'any' }),
  controller.upsert,
);

eventToursRouter.post(
  '/:eventId/tour/itinerary',
  validate({ params: eventIdParamsSchema, body: itineraryItemSchema }),
  policy('event:update', { scope: 'any' }),
  controller.addItem,
);

eventToursRouter.delete(
  '/:eventId/tour/itinerary/:itemId',
  validate({ params: itemIdParamsSchema }),
  policy('event:update', { scope: 'any' }),
  controller.removeItem,
);

eventToursRouter.post(
  '/:eventId/tour/groups',
  validate({ params: eventIdParamsSchema, body: tourGroupSchema }),
  policy('event:update', { scope: 'any' }),
  controller.addGroup,
);

eventToursRouter.delete(
  '/:eventId/tour/groups/:groupId',
  validate({ params: groupIdParamsSchema }),
  policy('event:update', { scope: 'any' }),
  controller.removeGroup,
);
