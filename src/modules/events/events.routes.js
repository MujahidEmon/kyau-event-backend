import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createEventSchema,
  updateEventSchema,
  approveEventSchema,
  rejectEventSchema,
  cancelEventSchema,
  registrationWindowSchema,
  eventIdParamsSchema,
  listEventsQuerySchema,
  statusHistoryQuerySchema,
} from './events.validation.js';
import * as controller from './events.controller.js';

export const eventsRouter = Router();

// EV-01 — public discovery
eventsRouter.get('/', optionalAuthenticate(), validate({ query: listEventsQuerySchema }), controller.listPublic);

// Authorized management listing. MUST be declared before `/:id` so the literal
// path is not captured as an event id.
eventsRouter.get(
  '/manage/list',
  authenticate(),
  policy(['event:read_dept', 'event:read_any', 'event:read_assigned', 'event:create'], { mode: 'any', scope: 'any' }),
  validate({ query: listEventsQuerySchema }),
  controller.listManaged,
);

// EV-02 — detail (public if published+public; otherwise scoped)
eventsRouter.get(
  '/:id',
  optionalAuthenticate(),
  validate({ params: eventIdParamsSchema }),
  controller.detail,
);

// EV-03 — status history (scoped). Either the department-level or the
// assignment-level read key may satisfy it.
eventsRouter.get(
  '/:id/status-history',
  authenticate(),
  validate({ params: eventIdParamsSchema, query: statusHistoryQuerySchema }),
  policy(['event:read_dept', 'event:read_assigned'], { mode: 'any', scope: 'any' }),
  controller.statusHistory,
);

// EV-10 — create draft
eventsRouter.post(
  '/',
  authenticate(),
  policy('event:create', { scope: 'any' }),
  validate({ body: createEventSchema }),
  controller.create,
);

// EV-11 — edit
eventsRouter.patch(
  '/:id',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: updateEventSchema }),
  policy('event:update', { scope: 'any' }),
  controller.update,
);

// Lifecycle transitions (EV-12..EV-18). Each is guarded by its own permission;
// approval actions are denied by default until D-5 is decided.
eventsRouter.post(
  '/:id/submit',
  authenticate(),
  validate({ params: eventIdParamsSchema }),
  policy('event:submit', { scope: 'any' }),
  controller.submit,
);

// First approval stage — the department's HOD reviews a faculty submission.
eventsRouter.post(
  '/:id/hod-approve',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: approveEventSchema }),
  policy('event:hod_approve', { scope: 'any' }),
  controller.hodApprove,
);

eventsRouter.post(
  '/:id/hod-reject',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: rejectEventSchema }),
  policy('event:hod_reject', { scope: 'any' }),
  controller.hodReject,
);

// Final approval stage — Super Admin only.
eventsRouter.post(
  '/:id/approve',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: approveEventSchema }),
  policy('event:approve', { scope: 'any' }),
  controller.approve,
);

eventsRouter.post(
  '/:id/reject',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: rejectEventSchema }),
  policy('event:reject', { scope: 'any' }),
  controller.reject,
);

eventsRouter.post(
  '/:id/publish',
  authenticate(),
  validate({ params: eventIdParamsSchema }),
  policy('event:publish', { scope: 'any' }),
  controller.publish,
);

eventsRouter.post(
  '/:id/cancel',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: cancelEventSchema }),
  policy('event:cancel', { scope: 'any' }),
  controller.cancel,
);

eventsRouter.post(
  '/:id/complete',
  authenticate(),
  validate({ params: eventIdParamsSchema }),
  policy('event:complete', { scope: 'any' }),
  controller.complete,
);

eventsRouter.post(
  '/:id/archive',
  authenticate(),
  validate({ params: eventIdParamsSchema }),
  policy('event:archive', { scope: 'any' }),
  controller.archive,
);

// EV-19 — registration window
eventsRouter.patch(
  '/:id/registration-window',
  authenticate(),
  validate({ params: eventIdParamsSchema, body: registrationWindowSchema }),
  policy('event:update', { scope: 'any' }),
  controller.updateRegistrationWindow,
);
