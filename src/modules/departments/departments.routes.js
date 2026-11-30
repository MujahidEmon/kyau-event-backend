import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createDepartmentSchema,
  updateDepartmentSchema,
  updateDepartmentStatusSchema,
  listDepartmentsQuerySchema,
  departmentIdParamsSchema,
} from './departments.validation.js';
import * as controller from './departments.controller.js';

export const departmentsRouter = Router();

departmentsRouter.use(authenticate());

// DP-01 — list (Super Admin: all; Dept Admin: own only, enforced in policy)
departmentsRouter.get(
  '/',
  policy('department:read', { scope: 'department' }),
  validate({ query: listDepartmentsQuerySchema }),
  controller.list,
);

// DP-02 — create (Super Admin only; no department grant for department:create)
departmentsRouter.post(
  '/',
  policy('department:create', { scope: 'global' }),
  validate({ body: createDepartmentSchema }),
  controller.create,
);

// DP-03 — detail (scoped: the service returns 404 for another department).
departmentsRouter.get(
  '/:id',
  validate({ params: departmentIdParamsSchema }),
  policy('department:read', { scope: 'any' }),
  controller.detail,
);

// DP-04 — update
departmentsRouter.patch(
  '/:id',
  validate({ params: departmentIdParamsSchema, body: updateDepartmentSchema }),
  policy('department:update', { scope: 'department' }),
  controller.update,
);

// DP-05 — activate/deactivate
departmentsRouter.patch(
  '/:id/status',
  validate({ params: departmentIdParamsSchema, body: updateDepartmentStatusSchema }),
  policy('department:deactivate', { scope: 'global' }),
  controller.updateStatus,
);
