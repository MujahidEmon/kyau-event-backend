import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const userStatusSchema = z.enum(['ACTIVE', 'INACTIVE']);

// Fields a client must never be able to set directly. Rejecting (rather than
// silently stripping) makes mass-assignment attempts visible, per §9.
const PROTECTED_FIELDS = ['passwordHash', 'password', 'tokenVersion', 'status', 'id', 'roles', 'createdAt'];

function rejectProtected(data, ctx) {
  for (const field of PROTECTED_FIELDS) {
    if (data[field] !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `Field "${field}" cannot be set directly` });
    }
  }
}

export const updateMeSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email('Enter a valid email address').max(254).optional(),
    // Required only when the email (the sign-in name) changes.
    currentPassword: z.string().min(1).max(128).optional(),
    phone: z
      .union([
        z.string().trim().min(6).max(20),
        z.literal(''),
        z.null(),
      ])
      .transform((value) => (value === '' || value === null ? null : value))
      .optional(),
    avatarMediaId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectProtected(data, ctx);
    if (Object.keys(data).length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Provide at least one field to update' });
    }
  });

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().min(6).max(20).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectProtected(data, ctx);
    if (Object.keys(data).length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Provide at least one field to update' });
    }
  });

export const createUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254).optional(),
    studentId: z.string().trim().min(1).max(64).optional(),
    phone: z.string().trim().min(6).max(20).optional(),
    departmentId: z.string().uuid().optional(),
    roleIds: z.array(z.string().uuid()).max(10).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectProtected(data, ctx);
    if (!data.email && !data.studentId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Provide email or studentId as the login identifier' });
    }
  });

export const updateStatusSchema = z.object({ status: userStatusSchema }).strict();

export const assignRoleSchema = z
  .object({
    roleId: z.string().uuid(),
    departmentId: z.string().uuid().optional(),
  })
  .strict();

export const listUsersQuerySchema = paginationQuerySchema.extend({
  departmentId: z.string().uuid().optional(),
  role: z.string().trim().max(40).optional(),
  status: userStatusSchema.optional(),
  q: z.string().trim().max(120).optional(),
});

export const userIdParamsSchema = z.object({ id: z.string().uuid() });
export const roleParamsSchema = z.object({ id: z.string().uuid(), roleId: z.string().uuid() });
