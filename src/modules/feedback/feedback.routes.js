import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { eventIdParamsSchema, upsertFormSchema, submitFeedbackSchema } from './feedback.validation.js';
import * as controller from './feedback.controller.js';

// Mounted under /events.
export const eventFeedbackRouter = Router();
eventFeedbackRouter.use(authenticate());

// Participants need the questions to render the form; staff need it to edit.
eventFeedbackRouter.get(
  '/:eventId/feedback-form',
  validate({ params: eventIdParamsSchema }),
  controller.getForm,
);

eventFeedbackRouter.put(
  '/:eventId/feedback-form',
  validate({ params: eventIdParamsSchema, body: upsertFormSchema }),
  policy('event:update', { scope: 'any' }),
  controller.upsertForm,
);

eventFeedbackRouter.post(
  '/:eventId/feedback',
  validate({ params: eventIdParamsSchema, body: submitFeedbackSchema }),
  policy('feedback:submit_self', { scope: 'any' }),
  controller.submit,
);

eventFeedbackRouter.get(
  '/:eventId/feedback/summary',
  validate({ params: eventIdParamsSchema }),
  policy('feedback:read_summary', { scope: 'any' }),
  controller.summary,
);
