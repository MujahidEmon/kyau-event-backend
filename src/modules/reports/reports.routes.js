import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { eventIdParamsSchema, participantQuerySchema, departmentIdParamsSchema } from './reports.validation.js';
import * as controller from './reports.controller.js';
import { PDF_REPORTS } from './reports.pdf.service.js';

// Mounted under /events/:eventId/reports
export const eventReportsRouter = Router();
eventReportsRouter.use(authenticate());

const readGuard = policy('report:read_assigned', { scope: 'any' });

eventReportsRouter.get(
  '/:eventId/reports/summary',
  validate({ params: eventIdParamsSchema }),
  readGuard,
  controller.registrationSummary,
);

eventReportsRouter.get(
  '/:eventId/reports/registrations',
  validate({ params: eventIdParamsSchema }),
  readGuard,
  controller.registrationSummary,
);

eventReportsRouter.get(
  '/:eventId/reports/payments',
  validate({ params: eventIdParamsSchema }),
  readGuard,
  controller.paymentSummary,
);

eventReportsRouter.get(
  '/:eventId/reports/attendance',
  validate({ params: eventIdParamsSchema }),
  readGuard,
  controller.attendanceSummary,
);

eventReportsRouter.get(
  '/:eventId/reports/committees',
  validate({ params: eventIdParamsSchema }),
  readGuard,
  controller.committeeTaskSummary,
);

// PDF downloads: summary.pdf, attendance.pdf, participants.pdf, payments.pdf.
// The service checks the caller's grant on this exact event.
for (const [kind, { permissions }] of Object.entries(PDF_REPORTS)) {
  eventReportsRouter.get(
    `/:eventId/reports/${kind}.pdf`,
    validate({ params: eventIdParamsSchema }),
    policy(permissions, { mode: 'any', scope: 'any' }),
    controller.reportPdf(kind),
  );
}

// NOTE: the literal `.csv` path must be registered BEFORE the bare
// `participants` route so it is not treated as a suffix of the same path.
// (Express matches exact paths, so ordering matters only for overlapping
// prefixes — kept first here for clarity and safety.)
eventReportsRouter.get(
  '/:eventId/reports/participants.csv',
  validate({ params: eventIdParamsSchema, query: participantQuerySchema }),
  policy('report:export', { scope: 'any' }),
  controller.participantsCsv,
);

eventReportsRouter.get(
  '/:eventId/reports/participants',
  validate({ params: eventIdParamsSchema, query: participantQuerySchema }),
  readGuard,
  controller.participants,
);

// Department / institution roll-ups. Mounted under /reports.
export const reportsRouter = Router();
reportsRouter.use(authenticate());

reportsRouter.get(
  '/departments/:departmentId/summary',
  validate({ params: departmentIdParamsSchema }),
  policy(['report:read_dept', 'event:read_dept'], { mode: 'any', scope: 'any' }),
  controller.departmentSummary,
);

reportsRouter.get(
  '/institution/summary',
  policy('report:read_any', { scope: 'global' }),
  controller.institutionSummary,
);
