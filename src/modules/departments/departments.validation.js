import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const departmentStatusSchema = z.enum(['ACTIVE', 'INACTIVE']);

export const createDepartmentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z
    .string()
    .trim()
    .min(2)
    .max(16)
    .regex(/^[A-Za-z0-9-]+$/, 'Code may contain only letters, digits, and hyphens')
    .transform((v) => v.toUpperCase()),
});

// Only these fields are modifiable. Status is intentionally separate (DP-05).
export const updateDepartmentSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    code: z
      .string()
      .trim()
      .min(2)
      .max(16)
      .regex(/^[A-Za-z0-9-]+$/, 'Code may contain only letters, digits, and hyphens')
      .transform((v) => v.toUpperCase())
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'Provide at least one field to update' });

export const updateDepartmentStatusSchema = z.object({ status: departmentStatusSchema });

export const listDepartmentsQuerySchema = paginationQuerySchema.extend({
  status: departmentStatusSchema.optional(),
  q: z.string().trim().max(120).optional(),
});

export const departmentIdParamsSchema = z.object({ id: z.string().uuid() });
