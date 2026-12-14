import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  eventIdParamsSchema,
  registrationIdParamsSchema,
  certificateIdParamsSchema,
  verifyParamsSchema,
  certificateConfigSchema,
  revokeCertificateSchema,
  listCertificatesQuerySchema,
} from './certificates.validation.js';
import * as controller from './certificates.controller.js';

// Mounted under /events.
export const eventCertificatesRouter = Router();
eventCertificatesRouter.use(authenticate());

eventCertificatesRouter.get(
  '/:eventId/certificate-config',
  validate({ params: eventIdParamsSchema }),
  policy(['event:update', 'certificate:issue'], { mode: 'any', scope: 'any' }),
  controller.getConfig,
);

eventCertificatesRouter.put(
  '/:eventId/certificate-config',
  validate({ params: eventIdParamsSchema, body: certificateConfigSchema }),
  policy('event:update', { scope: 'any' }),
  controller.upsertConfig,
);

eventCertificatesRouter.get(
  '/:eventId/certificates',
  validate({ params: eventIdParamsSchema, query: listCertificatesQuerySchema }),
  policy('certificate:issue', { scope: 'any' }),
  controller.listForEvent,
);

// Eligibility roster and bulk issuance.
eventCertificatesRouter.get(
  '/:eventId/certificates/eligible',
  validate({ params: eventIdParamsSchema, query: listCertificatesQuerySchema }),
  policy('certificate:issue', { scope: 'any' }),
  controller.listEligible,
);

eventCertificatesRouter.post(
  '/:eventId/certificates/bulk',
  validate({ params: eventIdParamsSchema }),
  policy('certificate:issue', { scope: 'any' }),
  controller.bulkIssue,
);

// Mounted under /registrations.
export const registrationCertificatesRouter = Router();
registrationCertificatesRouter.use(authenticate());

registrationCertificatesRouter.get(
  '/:id/certificate',
  validate({ params: registrationIdParamsSchema }),
  policy(['certificate:read_self', 'certificate:issue'], { mode: 'any', scope: 'any' }),
  controller.getForRegistration,
);

registrationCertificatesRouter.post(
  '/:id/certificate',
  validate({ params: registrationIdParamsSchema }),
  policy('certificate:issue', { scope: 'any' }),
  controller.issue,
);

// Mounted under /certificates.
export const certificatesRouter = Router();

// Public verification — must be declared before the auth guard is applied.
certificatesRouter.get('/verify/:code', validate({ params: verifyParamsSchema }), controller.verify);

certificatesRouter.use(authenticate());

certificatesRouter.get(
  '/:id/download',
  validate({ params: certificateIdParamsSchema }),
  policy(['certificate:read_self', 'certificate:issue'], { mode: 'any', scope: 'any' }),
  controller.download,
);

certificatesRouter.post(
  '/:id/revoke',
  validate({ params: certificateIdParamsSchema, body: revokeCertificateSchema }),
  policy('certificate:revoke', { scope: 'any' }),
  controller.revoke,
);

certificatesRouter.post(
  '/:id/reissue',
  validate({ params: certificateIdParamsSchema }),
  policy('certificate:issue', { scope: 'any' }),
  controller.reissue,
);
