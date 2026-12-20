import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  listNotificationsQuerySchema,
  notificationIdParamsSchema,
  registerPushTokenSchema,
  unregisterPushTokenSchema,
  eventIdParamsSchema,
  createAnnouncementSchema,
} from './notifications.validation.js';
import * as controller from './notifications.controller.js';

// In-app notifications (owner-only). Mounted under /notifications.
export const notificationsRouter = Router();
notificationsRouter.use(authenticate());

notificationsRouter.get('/', validate({ query: listNotificationsQuerySchema }), controller.list);
notificationsRouter.post('/read-all', controller.markAllRead);
notificationsRouter.post(
  '/push-tokens',
  validate({ body: registerPushTokenSchema }),
  controller.registerPushToken,
);
notificationsRouter.delete(
  '/push-tokens',
  validate({ body: unregisterPushTokenSchema }),
  controller.unregisterPushToken,
);
notificationsRouter.patch('/:id/read', validate({ params: notificationIdParamsSchema }), controller.markRead);

// Event announcements. Mounted under /events.
export const eventAnnouncementsRouter = Router();
eventAnnouncementsRouter.use(authenticate());

eventAnnouncementsRouter.get(
  '/:eventId/announcements',
  validate({ params: eventIdParamsSchema }),
  controller.listAnnouncements,
);

eventAnnouncementsRouter.post(
  '/:eventId/announcements',
  validate({ params: eventIdParamsSchema, body: createAnnouncementSchema }),
  policy('event:update', { scope: 'any' }),
  controller.createAnnouncement,
);
