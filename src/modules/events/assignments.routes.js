import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createAssignmentSchema,
  updateAssignmentSchema,
  assignmentParamsSchema,
  eventIdParamsSchema,
  customRoleParamsSchema,
  assignableUsersQuerySchema,
  assignmentHistoryQuerySchema,
  createCustomRoleSchema,
} from './assignments.validation.js';
import * as controller from './assignments.controller.js';

// Mounted under /events. Staff assignment is gated by `event:assign_staff`; the
// service resolves the event's department/event scope and returns 403/404.
export const eventAssignmentsRouter = Router();
eventAssignmentsRouter.use(authenticate());

eventAssignmentsRouter.get(
  '/:eventId/assignments',
  validate({ params: eventIdParamsSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.list,
);

eventAssignmentsRouter.get(
  '/:eventId/assignments/history',
  validate({ params: eventIdParamsSchema, query: assignmentHistoryQuerySchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.history,
);

eventAssignmentsRouter.post(
  '/:eventId/assignments',
  validate({ params: eventIdParamsSchema, body: createAssignmentSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.create,
);

eventAssignmentsRouter.patch(
  '/:eventId/assignments/:assignmentId',
  validate({ params: assignmentParamsSchema, body: updateAssignmentSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.update,
);

eventAssignmentsRouter.delete(
  '/:eventId/assignments/:assignmentId',
  validate({ params: assignmentParamsSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.remove,
);

// Directory search for the assignment picker (scoped to events the caller manages).
eventAssignmentsRouter.get(
  '/:eventId/assignable-users',
  validate({ params: eventIdParamsSchema, query: assignableUsersQuerySchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.assignableUsers,
);

// Per-event custom roles.
eventAssignmentsRouter.get(
  '/:eventId/event-roles',
  validate({ params: eventIdParamsSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.listRoles,
);

eventAssignmentsRouter.post(
  '/:eventId/event-roles',
  validate({ params: eventIdParamsSchema, body: createCustomRoleSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.createRole,
);

eventAssignmentsRouter.delete(
  '/:eventId/event-roles/:roleId',
  validate({ params: customRoleParamsSchema }),
  policy('event:assign_staff', { scope: 'any' }),
  controller.deleteRole,
);
