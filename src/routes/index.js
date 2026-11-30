import { Router } from 'express';
import { healthRouter } from './health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { usersRouter } from '../modules/users/users.routes.js';
import { departmentsRouter } from '../modules/departments/departments.routes.js';
import { eventsRouter } from '../modules/events/events.routes.js';
import { eventCategoriesRouter } from '../modules/event-categories/event-categories.routes.js';

export const apiRouter = Router();

apiRouter.use(healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/departments', departmentsRouter);
apiRouter.use('/event-categories', eventCategoriesRouter);
apiRouter.use('/events', eventsRouter);
