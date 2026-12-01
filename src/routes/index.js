import { Router } from 'express';
import { healthRouter } from './health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { usersRouter } from '../modules/users/users.routes.js';
import { departmentsRouter } from '../modules/departments/departments.routes.js';
import { eventsRouter } from '../modules/events/events.routes.js';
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
import { eventReportsRouter } from '../modules/reports/reports.routes.js';

export const apiRouter = Router();

apiRouter.use(healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/departments', departmentsRouter);
apiRouter.use('/event-categories', eventCategoriesRouter);
// eventsRouter first: it owns the bare `/events/:id` routes. The registration
// and payment sub-routers only add deeper paths and must not shadow event reads.
apiRouter.use('/events', eventsRouter);
apiRouter.use('/events', eventRegistrationsRouter);
apiRouter.use('/events', eventPaymentsRouter);
apiRouter.use('/events', eventAttendanceRouter);
apiRouter.use('/events', eventCommitteesRouter);
apiRouter.use('/events', eventToursRouter);
apiRouter.use('/events', eventAnnouncementsRouter);
apiRouter.use('/events', eventReportsRouter);
apiRouter.use('/registrations', registrationsRouter);
apiRouter.use('/registrations', registrationPaymentsRouter);
apiRouter.use('/registrations', registrationRefundRouter);
apiRouter.use('/registrations', registrationTicketRouter);
apiRouter.use('/payment-configs', paymentConfigRouter);
apiRouter.use('/payment-submissions', paymentSubmissionsRouter);
apiRouter.use('/payment-submissions', paymentReviewRouter);
apiRouter.use('/tickets', ticketsRouter);
apiRouter.use('/attendance', attendanceRouter);
apiRouter.use('/committees', committeesRouter);
apiRouter.use('/tasks', tasksRouter);
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/media', mediaRouter);
