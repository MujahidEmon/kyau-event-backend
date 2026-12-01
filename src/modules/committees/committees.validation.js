import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const COMMITTEE_TYPES = Object.freeze([
  'ORGANIZING',
  'REGISTRATION',
  'TRANSPORT',
  'FINANCE',
  'HOSPITALITY',
  'DISCIPLINE',
  'MEDIA',
  'DECORATION',
  'TECHNICAL',
  'RECEPTION',
  'CULTURAL',
  'VOLUNTEER',
]);

export const TASK_STATUSES = Object.freeze(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']);

export const createCommitteeSchema = z
  .object({
    type: z.enum(COMMITTEE_TYPES),
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
  })
  .strict();

export const updateCommitteeSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update' });

export const addMemberSchema = z
  .object({
    userId: z.string().uuid(),
    roleInCommittee: z.enum(['LEAD', 'MEMBER']).default('MEMBER'),
  })
  .strict();

export const createTaskSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(2000).optional(),
    assigneeId: z.string().uuid().optional(),
    dueAt: z.string().datetime({ offset: true }).transform((v) => new Date(v)).optional(),
    status: z.enum(TASK_STATUSES).default('TODO'),
  })
  .strict();

/** A member may only send status/notes on their own task. */
export const updateOwnTaskSchema = z
  .object({
    status: z.enum(TASK_STATUSES).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide status or notes' });

/** Leads/managers may edit any task field. */
export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).transform((v) => new Date(v)).nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update' });

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const committeeIdParamsSchema = z.object({ id: z.string().uuid() });
export const taskIdParamsSchema = z.object({ id: z.string().uuid() });
export const memberParamsSchema = z.object({ id: z.string().uuid(), userId: z.string().uuid() });

export const listTasksQuerySchema = paginationQuerySchema.extend({
  status: z.enum(TASK_STATUSES).optional(),
  assigneeId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
});
