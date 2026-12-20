import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  createCommitteeSchema,
  updateCommitteeSchema,
  addMemberSchema,
  createTaskSchema,
  updateTaskSchema,
  listTasksQuerySchema,
  eventIdParamsSchema,
  committeeIdParamsSchema,
  taskIdParamsSchema,
  memberParamsSchema,
} from './committees.validation.js';
import * as controller from './committees.controller.js';

// Event-scoped (mounted under /events)
export const eventCommitteesRouter = Router();
eventCommitteesRouter.use(authenticate());

eventCommitteesRouter.get(
  '/:eventId/committees',
  validate({ params: eventIdParamsSchema }),
  policy('committee:read_assigned', { scope: 'any' }),
  controller.listForEvent,
);

eventCommitteesRouter.post(
  '/:eventId/committees',
  validate({ params: eventIdParamsSchema, body: createCommitteeSchema }),
  policy('committee:manage', { scope: 'any' }),
  controller.create,
);

// Committee-scoped (mounted under /committees)
export const committeesRouter = Router();
committeesRouter.use(authenticate());

committeesRouter.get('/me', validate({ query: listTasksQuerySchema }), controller.myCommittees);

committeesRouter.get(
  '/:id',
  validate({ params: committeeIdParamsSchema }),
  policy('committee:read_assigned', { scope: 'any' }),
  controller.detail,
);

committeesRouter.patch(
  '/:id',
  validate({ params: committeeIdParamsSchema, body: updateCommitteeSchema }),
  policy('committee:manage', { scope: 'any' }),
  controller.update,
);

committeesRouter.delete(
  '/:id',
  validate({ params: committeeIdParamsSchema }),
  policy('committee:manage', { scope: 'any' }),
  controller.remove,
);

committeesRouter.post(
  '/:id/members',
  validate({ params: committeeIdParamsSchema, body: addMemberSchema }),
  policy('committee:manage', { scope: 'any' }),
  controller.addMember,
);

committeesRouter.delete(
  '/:id/members/:userId',
  validate({ params: memberParamsSchema }),
  policy('committee:manage', { scope: 'any' }),
  controller.removeMember,
);

committeesRouter.get(
  '/:id/tasks',
  validate({ params: committeeIdParamsSchema, query: listTasksQuerySchema }),
  policy('committee:read_assigned', { scope: 'any' }),
  controller.listTasks,
);

committeesRouter.post(
  '/:id/tasks',
  validate({ params: committeeIdParamsSchema, body: createTaskSchema }),
  policy('committee:manage_tasks', { scope: 'any' }),
  controller.createTask,
);

// Task actions (mounted under /tasks)
export const tasksRouter = Router();
tasksRouter.use(authenticate());

tasksRouter.patch(
  '/:id',
  validate({ params: taskIdParamsSchema, body: updateTaskSchema }),
  policy(['committee:manage_tasks', 'committee:update_own_task'], { mode: 'any', scope: 'any' }),
  controller.updateTask,
);

tasksRouter.delete(
  '/:id',
  validate({ params: taskIdParamsSchema }),
  policy('committee:manage_tasks', { scope: 'any' }),
  controller.deleteTask,
);
