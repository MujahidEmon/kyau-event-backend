import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { ASSIGNMENT_GRANTS, PERMISSION_KEYS } from '../access-control/permissions.constants.js';

// Valid catalog assignment types are exactly the keys of ASSIGNMENT_GRANTS,
// which is also the source of truth for what each type grants.
export const ASSIGNMENT_TYPES = Object.freeze(Object.keys(ASSIGNMENT_GRANTS));

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const assignmentParamsSchema = z.object({
  eventId: z.string().uuid(),
  assignmentId: z.string().uuid(),
});

export const customRoleParamsSchema = z.object({
  eventId: z.string().uuid(),
  roleId: z.string().uuid(),
});

const permissionKeySchema = z.enum(PERMISSION_KEYS);

export const createAssignmentSchema = z
  .object({
    userId: z.string().uuid(),
    assignmentType: z.enum(ASSIGNMENT_TYPES).optional(),
    customRoleId: z.string().uuid().optional(),
    permissions: z.array(permissionKeySchema).max(100).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasType = data.assignmentType !== undefined;
    const hasCustom = data.customRoleId !== undefined;
    if (hasType === hasCustom) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['assignmentType'],
        message: 'Provide exactly one of assignmentType or customRoleId',
      });
    }
  });

export const updateAssignmentSchema = z
  .object({
    assignmentType: z.enum(ASSIGNMENT_TYPES).optional(),
    customRoleId: z.string().uuid().nullable().optional(),
    permissions: z.array(permissionKeySchema).max(100).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const assignableUsersQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  role: z.enum(['STUDENT', 'FACULTY', 'FACULTY_STAFF']).optional(),
  departmentId: z.string().uuid().optional(),
});

export const assignmentHistoryQuerySchema = paginationQuerySchema;

export const createCustomRoleSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(500).optional(),
    permissions: z.array(permissionKeySchema).min(1).max(100),
  })
  .strict();
