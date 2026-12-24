import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createSessionSchema,
  updateSessionSchema,
  createSpeakerSchema,
  updateSpeakerSchema,
  eventIdParamsSchema,
  sessionIdParamsSchema,
  speakerIdParamsSchema,
} from './sessions.validation.js';
import * as controller from './sessions.controller.js';

/**
 * Event sessions and speakers (PROJECT_CONTEXT §5.10, §5.11).
 * Mounted under /events — both are sub-resources of an event.
 *
 * The `policy` guard is a coarse gate; every service function re-checks the
 * target event (department/assignment scope) and returns 404 when out of scope.
 */
export const eventSessionsRouter = Router();
eventSessionsRouter.use(authenticate());

// Sessions
eventSessionsRouter.get(
  '/:eventId/sessions',
  validate({ params: eventIdParamsSchema }),
  policy(['event:read_dept', 'event:read_assigned', 'event:read_public'], { mode: 'any', scope: 'any' }),
  controller.listSessions,
);

eventSessionsRouter.post(
  '/:eventId/sessions',
  validate({ params: eventIdParamsSchema, body: createSessionSchema }),
  policy('event:update', { scope: 'any' }),
  controller.createSession,
);

eventSessionsRouter.patch(
  '/:eventId/sessions/:sessionId',
  validate({ params: sessionIdParamsSchema, body: updateSessionSchema }),
  policy('event:update', { scope: 'any' }),
  controller.updateSession,
);

eventSessionsRouter.delete(
  '/:eventId/sessions/:sessionId',
  validate({ params: sessionIdParamsSchema }),
  policy('event:update', { scope: 'any' }),
  controller.deleteSession,
);

// Speakers
eventSessionsRouter.get(
  '/:eventId/speakers',
  validate({ params: eventIdParamsSchema }),
  policy(['event:read_dept', 'event:read_assigned', 'event:read_public'], { mode: 'any', scope: 'any' }),
  controller.listSpeakers,
);

eventSessionsRouter.post(
  '/:eventId/speakers',
  validate({ params: eventIdParamsSchema, body: createSpeakerSchema }),
  policy('event:update', { scope: 'any' }),
  controller.addSpeaker,
);

eventSessionsRouter.patch(
  '/:eventId/speakers/:speakerId',
  validate({ params: speakerIdParamsSchema, body: updateSpeakerSchema }),
  policy('event:update', { scope: 'any' }),
  controller.updateSpeaker,
);

eventSessionsRouter.delete(
  '/:eventId/speakers/:speakerId',
  validate({ params: speakerIdParamsSchema }),
  policy('event:update', { scope: 'any' }),
  controller.removeSpeaker,
);
