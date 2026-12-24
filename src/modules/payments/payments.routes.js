import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  putPaymentConfigSchema,
  methodAccountSchema,
  submitPaymentSchema,
  listSubmissionsQuerySchema,
  eventIdParamsSchema,
  registrationIdParamsSchema,
  submissionIdParamsSchema,
  configAccountParamsSchema,
} from './payments.validation.js';
import { bulkVerifyPaymentsSchema } from './payments.review.validation.js';
import * as controller from './payments.controller.js';

// Event-scoped payment configuration (mounted under /events).
export const eventPaymentsRouter = Router();
eventPaymentsRouter.use(authenticate());

eventPaymentsRouter.get(
  '/:eventId/payment-config',
  validate({ params: eventIdParamsSchema }),
  policy(['payment:configure', 'payment:read_assigned', 'payment:submit_self'], { mode: 'any', scope: 'any' }),
  controller.getConfig,
);

eventPaymentsRouter.put(
  '/:eventId/payment-config',
  validate({ params: eventIdParamsSchema, body: putPaymentConfigSchema }),
  policy('payment:configure', { scope: 'any' }),
  controller.putConfig,
);

eventPaymentsRouter.post(
  '/:eventId/payment-config/method-accounts',
  validate({ params: eventIdParamsSchema, body: methodAccountSchema }),
  policy('payment:configure', { scope: 'any' }),
  controller.upsertMethodAccount,
);

eventPaymentsRouter.get(
  '/:eventId/payment-submissions',
  validate({ params: eventIdParamsSchema, query: listSubmissionsQuerySchema }),
  policy('payment:read_assigned', { scope: 'any' }),
  controller.listForEvent,
);

// PY-11b — verify many submissions for an event (verifier). Each item is an
// independent decision; the response reports per-item results.
eventPaymentsRouter.post(
  '/:eventId/payment-submissions/bulk-verify',
  validate({ params: eventIdParamsSchema, body: bulkVerifyPaymentsSchema }),
  policy('payment:verify', { scope: 'any' }),
  controller.bulkVerify,
);

// Payment-account deletion is keyed by config+account; mounted at the top level.
export const paymentConfigRouter = Router();
paymentConfigRouter.use(authenticate());
paymentConfigRouter.delete(
  '/:configId/method-accounts/:accountId',
  validate({ params: configAccountParamsSchema }),
  policy('payment:configure', { scope: 'any' }),
  controller.deleteMethodAccount,
);

// Registration-scoped payment routes (mounted under /registrations).
export const registrationPaymentsRouter = Router();
registrationPaymentsRouter.use(authenticate());

registrationPaymentsRouter.post(
  '/:id/payments',
  validate({ params: registrationIdParamsSchema, body: submitPaymentSchema }),
  controller.submit,
);

registrationPaymentsRouter.get(
  '/:id/payments',
  validate({ params: registrationIdParamsSchema }),
  controller.listForRegistration,
);

// Submission routes (mounted under /payment-submissions).
export const paymentSubmissionsRouter = Router();
paymentSubmissionsRouter.use(authenticate());

paymentSubmissionsRouter.get(
  '/:id/proof',
  validate({ params: submissionIdParamsSchema }),
  controller.proof,
);

paymentSubmissionsRouter.get(
  '/:id',
  validate({ params: submissionIdParamsSchema }),
  controller.detail,
);
