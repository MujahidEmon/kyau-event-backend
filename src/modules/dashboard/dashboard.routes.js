import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { departmentIdParamsSchema } from './dashboard.validation.js';
import * as controller from './dashboard.controller.js';

// Mounted under /dashboard. Every authenticated user gets a scoped landing page;
// the service derives what they may see from their grants.
export const dashboardRouter = Router();
dashboardRouter.use(authenticate());

dashboardRouter.get('/', controller.overview);

dashboardRouter.get(
  '/departments/:departmentId',
  validate({ params: departmentIdParamsSchema }),
  policy(['report:read_dept', 'event:read_dept'], { mode: 'any', scope: 'any' }),
  controller.departmentSummary,
);

dashboardRouter.get(
  '/institution',
  policy('report:read_any', { scope: 'global' }),
  controller.institutionSummary,
);
