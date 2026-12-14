import { Router } from 'express';
import { registerRoutes } from './registry.js';
import { healthRouter } from './health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { usersRouter } from '../modules/users/users.routes.js';
import { departmentsRouter } from '../modules/departments/departments.routes.js';
import { eventsRouter } from '../modules/events/events.routes.js';
import { eventSessionsRouter } from '../modules/events/sessions.routes.js';
import { eventAssignmentsRouter } from '../modules/events/assignments.routes.js';
import { eventCategoriesRouter } from '../modules/event-categories/event-categories.routes.js';
import { registrationsRouter, eventRegistrationsRouter } from '../modules/registrations/registrations.routes.js';
import {
  eventPaymentsRouter,
  paymentConfigRouter,
  registrationPaymentsRouter,
  paymentSubmissionsRouter,
} from '../modules/payments/payments.routes.js';
import { mediaRouter } from '../modules/media/media.routes.js';
import { paymentReviewRouter, registrationRefundRouter } from '../modules/payments/payments.review.routes.js';
import { registrationTicketRouter, ticketsRouter } from '../modules/attendance/tickets.routes.js';
import { eventAttendanceRouter, attendanceRouter } from '../modules/attendance/attendance.routes.js';
import { eventCommitteesRouter, committeesRouter, tasksRouter } from '../modules/committees/committees.routes.js';
import { eventToursRouter } from '../modules/tours/tours.routes.js';
import { notificationsRouter, eventAnnouncementsRouter } from '../modules/notifications/notifications.routes.js';
import { eventEmailsRouter } from '../modules/email/email.routes.js';
import { eventReportsRouter, reportsRouter } from '../modules/reports/reports.routes.js';
import { dashboardRouter } from '../modules/dashboard/dashboard.routes.js';
import { eventFeedbackRouter } from '../modules/feedback/feedback.routes.js';
import {
  eventCertificatesRouter,
  registrationCertificatesRouter,
  certificatesRouter,
} from '../modules/certificates/certificates.routes.js';
import {
  venuesRouter,
  eventVenuesRouter,
  venueAllocationsRouter,
} from '../modules/venues/venues.routes.js';

export const apiRouter = Router();

apiRouter.use(healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/departments', departmentsRouter);
apiRouter.use('/event-categories', eventCategoriesRouter);
// eventsRouter first: it owns the bare `/events/:id` routes. The registration
// and payment sub-routers only add deeper paths and must not shadow event reads.
apiRouter.use('/events', eventsRouter);
apiRouter.use('/events', eventSessionsRouter);
apiRouter.use('/events', eventAssignmentsRouter);
apiRouter.use('/events', eventRegistrationsRouter);
apiRouter.use('/events', eventPaymentsRouter);
apiRouter.use('/events', eventAttendanceRouter);
apiRouter.use('/events', eventCommitteesRouter);
apiRouter.use('/events', eventToursRouter);
apiRouter.use('/events', eventAnnouncementsRouter);
apiRouter.use('/events', eventEmailsRouter);
apiRouter.use('/events', eventReportsRouter);
apiRouter.use('/events', eventFeedbackRouter);
apiRouter.use('/events', eventCertificatesRouter);
apiRouter.use('/events', eventVenuesRouter);
apiRouter.use('/venues', venuesRouter);
apiRouter.use('/venue-allocations', venueAllocationsRouter);
apiRouter.use('/registrations', registrationsRouter);
apiRouter.use('/registrations', registrationPaymentsRouter);
apiRouter.use('/registrations', registrationRefundRouter);
apiRouter.use('/registrations', registrationTicketRouter);
apiRouter.use('/registrations', registrationCertificatesRouter);
apiRouter.use('/payment-configs', paymentConfigRouter);
apiRouter.use('/payment-submissions', paymentSubmissionsRouter);
apiRouter.use('/payment-submissions', paymentReviewRouter);
apiRouter.use('/tickets', ticketsRouter);
apiRouter.use('/attendance', attendanceRouter);
apiRouter.use('/committees', committeesRouter);
apiRouter.use('/tasks', tasksRouter);
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/media', mediaRouter);
apiRouter.use('/certificates', certificatesRouter);
apiRouter.use('/reports', reportsRouter);
apiRouter.use('/dashboard', dashboardRouter);

// Record every mounted route so the OpenAPI drift test can compare the real
// surface against the documented one.
for (const [basePath, router] of [
  ['/api/v1', healthRouter],
  ['/api/v1/auth', authRouter],
  ['/api/v1/users', usersRouter],
  ['/api/v1/departments', departmentsRouter],
  ['/api/v1/event-categories', eventCategoriesRouter],
  ['/api/v1/events', eventsRouter],
  ['/api/v1/events', eventSessionsRouter],
  ['/api/v1/events', eventAssignmentsRouter],
  ['/api/v1/events', eventRegistrationsRouter],
  ['/api/v1/events', eventPaymentsRouter],
  ['/api/v1/events', eventAttendanceRouter],
  ['/api/v1/events', eventCommitteesRouter],
  ['/api/v1/events', eventToursRouter],
  ['/api/v1/events', eventAnnouncementsRouter],
  ['/api/v1/events', eventEmailsRouter],
  ['/api/v1/events', eventReportsRouter],
  ['/api/v1/events', eventFeedbackRouter],
  ['/api/v1/events', eventCertificatesRouter],
  ['/api/v1/events', eventVenuesRouter],
  ['/api/v1/venues', venuesRouter],
  ['/api/v1/venue-allocations', venueAllocationsRouter],
  ['/api/v1/registrations', registrationsRouter],
  ['/api/v1/registrations', registrationPaymentsRouter],
  ['/api/v1/registrations', registrationRefundRouter],
  ['/api/v1/registrations', registrationTicketRouter],
  ['/api/v1/registrations', registrationCertificatesRouter],
  ['/api/v1/payment-configs', paymentConfigRouter],
  ['/api/v1/payment-submissions', paymentSubmissionsRouter],
  ['/api/v1/payment-submissions', paymentReviewRouter],
  ['/api/v1/tickets', ticketsRouter],
  ['/api/v1/attendance', attendanceRouter],
  ['/api/v1/committees', committeesRouter],
  ['/api/v1/tasks', tasksRouter],
  ['/api/v1/notifications', notificationsRouter],
  ['/api/v1/media', mediaRouter],
  ['/api/v1/certificates', certificatesRouter],
  ['/api/v1/reports', reportsRouter],
  ['/api/v1/dashboard', dashboardRouter],
]) {
  registerRoutes(router, basePath);
}
