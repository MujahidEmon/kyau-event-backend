import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createRegistrationSchema,
  rejectRegistrationSchema,
  cancelRegistrationSchema,
  createFormFieldSchema,
  updateFormFieldSchema,
  listRegistrationsQuerySchema,
  eventIdParamsSchema,
  registrationIdParamsSchema,
  eventIdFormFieldParamsSchema,
} from './registrations.validation.js';
import * as controller from './registrations.controller.js';

export const registrationsRouter = Router();

registrationsRouter.use(authenticate());

// RG-03 — my registrations
registrationsRouter.get(
  '/me',
  validate({ query: listRegistrationsQuerySchema }),
  controller.listMine,
);

// RG-11 — my status history
registrationsRouter.get(
  '/:id/status-history',
  validate({ params: registrationIdParamsSchema, query: listRegistrationsQuerySchema }),
  controller.statusHistory,
);

// RG-09 — cancel self
registrationsRouter.post(
  '/:id/cancel',
  validate({ params: registrationIdParamsSchema, body: cancelRegistrationSchema }),
  controller.cancel,
);

// Ticket email — resend and preview (owner or staff with event scope).
registrationsRouter.post(
  '/:id/ticket/email',
  validate({ params: registrationIdParamsSchema }),
  controller.resendTicketEmail,
);

registrationsRouter.get(
  '/:id/ticket/email/preview',
  validate({ params: registrationIdParamsSchema }),
  controller.previewTicketEmail,
);

// RG-05 / RG-06 — approve / reject (staff). `scope: any` gates on holding the
// key; the service performs the event-scope check and returns 404.
registrationsRouter.post(
  '/:id/approve',
  validate({ params: registrationIdParamsSchema }),
  policy('registration:approve', { scope: 'any' }),
  controller.approve,
);

registrationsRouter.post(
  '/:id/reject',
  validate({ params: registrationIdParamsSchema, body: rejectRegistrationSchema }),
  policy('registration:reject', { scope: 'any' }),
  controller.reject,
);

// RG-07 — waitlist (not approved; returns 501)
registrationsRouter.post(
  '/:id/waitlist',
  validate({ params: registrationIdParamsSchema }),
  policy('registration:waitlist', { scope: 'any' }),
  controller.waitlist,
);

// RG-04 — detail (owner or staff scope; enforced in service)
registrationsRouter.get(
  '/:id',
  validate({ params: registrationIdParamsSchema }),
  controller.detail,
);

// Event-scoped registration routes (mounted under /events in routes/index.js)
export const eventRegistrationsRouter = Router();

eventRegistrationsRouter.use(authenticate());

// RG-01 — self registration
eventRegistrationsRouter.post(
  '/:eventId/registrations',
  validate({ params: eventIdParamsSchema, body: createRegistrationSchema }),
  controller.register,
);

// RG-02 — list event registrations (staff). `scope: any` + service 404 check.
eventRegistrationsRouter.get(
  '/:eventId/registrations',
  validate({ params: eventIdParamsSchema, query: listRegistrationsQuerySchema }),
  policy(['registration:read_dept', 'registration:read_assigned'], { mode: 'any', scope: 'any' }),
  controller.listForEvent,
);

// RG-13 — form field definitions (public-ish read for participants)
eventRegistrationsRouter.get(
  '/:eventId/registration-form-fields',
  validate({ params: eventIdParamsSchema }),
  controller.listFormFields,
);

// RG-14..16 — form field management
eventRegistrationsRouter.post(
  '/:eventId/registration-form-fields',
  validate({ params: eventIdParamsSchema, body: createFormFieldSchema }),
  policy('event:update', { scope: 'any' }),
  controller.createFormField,
);

eventRegistrationsRouter.patch(
  '/:eventId/registration-form-fields/:fieldId',
  validate({ params: eventIdFormFieldParamsSchema, body: updateFormFieldSchema }),
  policy('event:update', { scope: 'any' }),
  controller.updateFormField,
);

eventRegistrationsRouter.delete(
  '/:eventId/registration-form-fields/:fieldId',
  validate({ params: eventIdFormFieldParamsSchema }),
  policy('event:update', { scope: 'any' }),
  controller.deleteFormField,
);
