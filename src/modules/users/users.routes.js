import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { sensitiveLimiter } from '../../middlewares/rate-limit.js';
import {
  updateMeSchema,
  updateUserSchema,
  createUserSchema,
  updateStatusSchema,
  assignRoleSchema,
  listUsersQuerySchema,
  userIdParamsSchema,
  roleParamsSchema,
} from './users.validation.js';
import * as controller from './users.controller.js';

export const usersRouter = Router();

usersRouter.use(authenticate());

// US-01 / US-02 — self profile
usersRouter.get('/me', controller.me);
usersRouter.patch(
  '/me',
  // Throttle password guesses without limiting ordinary profile edits.
  (req, res, next) => (req.body?.currentPassword ? sensitiveLimiter(req, res, next) : next()),
  validate({ body: updateMeSchema }),
  controller.updateMe,
);

// Self event duties (event assignments with their event summary). Declared
// before `/:id` so `/me/assignments` is not captured as a user id.
usersRouter.get('/me/assignments', controller.myAssignments);

// US-03 — list (Super Admin all; Dept Admin forced to own department).
// `scope: any` = must hold the key somewhere; the service constrains rows.
usersRouter.get(
  '/',
  policy('user:read_dept', { scope: 'any' }),
  validate({ query: listUsersQuerySchema }),
  controller.list,
);

// US-05 — provision (Super Admin only by default; D-1/D-H pending)
usersRouter.post(
  '/',
  policy('user:create', { scope: 'global' }),
  validate({ body: createUserSchema }),
  controller.create,
);

// US-04, US-06, US-07, US-10 — object routes.
// `scope: any` gates on holding the key; the service performs the department
// ownership check and returns 404 (not 403) so existence is not leaked.
usersRouter.get(
  '/:id',
  validate({ params: userIdParamsSchema }),
  policy('user:read_dept', { scope: 'any' }),
  controller.detail,
);

usersRouter.patch(
  '/:id',
  validate({ params: userIdParamsSchema, body: updateUserSchema }),
  policy('user:update', { scope: 'any' }),
  controller.update,
);

usersRouter.patch(
  '/:id/status',
  validate({ params: userIdParamsSchema, body: updateStatusSchema }),
  policy('user:deactivate', { scope: 'any' }),
  controller.updateStatus,
);

// Admin-generated password reset (D-3: no email provider; token delivered out of band).
usersRouter.post(
  '/:id/password-reset',
  validate({ params: userIdParamsSchema }),
  policy('user:update', { scope: 'any' }),
  controller.createPasswordReset,
);

usersRouter.get(
  '/:id/roles',
  validate({ params: userIdParamsSchema }),
  policy('user:read_dept', { scope: 'any' }),
  controller.listRoles,
);
usersRouter.post(
  '/:id/roles',
  validate({ params: userIdParamsSchema, body: assignRoleSchema }),
  policy('user:assign_role', { scope: 'global' }),
  controller.assignRole,
);
usersRouter.delete(
  '/:id/roles/:roleId',
  validate({ params: roleParamsSchema }),
  policy('user:assign_role', { scope: 'global' }),
  controller.revokeRole,
);

// Role catalog. Mounted at /roles so administrators can discover role ids for
// role assignment without hard-coding seeded ids.
export const rolesRouter = Router();
rolesRouter.use(authenticate());
rolesRouter.get('/', policy('user:assign_role', { scope: 'global' }), controller.roleCatalog);
