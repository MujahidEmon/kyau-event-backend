import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { REGISTRATION_STATUSES } from './registrations.constants.js';

const answerSchema = z
  .object({
    formFieldId: z.string().uuid(),
    value: z.string().max(5000).nullable().optional(),
    valueJson: z.any().optional(),
  })
  .refine((a) => a.value !== undefined || a.valueJson !== undefined, {
    message: 'Each answer needs a value or valueJson',
  });

/**
 * Registration input. NOTE: no `userId` is accepted — the participant is always
 * derived from the authenticated token (mass-assignment / IDOR defense).
 */
export const createRegistrationSchema = z
  .object({
    answers: z.array(answerSchema).max(50).default([]),
    documentMediaIds: z.array(z.string().uuid()).max(10).default([]),
  })
  .strict();

export const rejectRegistrationSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const cancelRegistrationSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .default({});

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const registrationIdParamsSchema = z.object({ id: z.string().uuid() });

export const listRegistrationsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(REGISTRATION_STATUSES).optional(),
  paymentStatus: z
    .enum(['UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'REFUNDED'])
    .optional(),
  q: z.string().trim().max(120).optional(),
});

// Form field definitions (event-scoped)
export const formFieldTypeSchema = z.enum([
  'TEXT',
  'TEXTAREA',
  'NUMBER',
  'DATE',
  'SELECT',
  'MULTISELECT',
  'CHECKBOX',
  'FILE',
]);

export const createFormFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(200),
    fieldType: formFieldTypeSchema,
    isRequired: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    orderIndex: z.number().int().min(0).max(999).default(0),
  })
  .strict()
  .superRefine((data, ctx) => {
    const needsOptions = ['SELECT', 'MULTISELECT'].includes(data.fieldType);
    if (needsOptions && (!data.options || data.options.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Select fields require options' });
    }
    if (!needsOptions && data.options) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Options are only valid for select fields' });
    }
  });

export const updateFormFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(200).optional(),
    fieldType: formFieldTypeSchema.optional(),
    isRequired: z.boolean().optional(),
    options: z.array(z.string().trim().min(1).max(200)).max(50).nullable().optional(),
    orderIndex: z.number().int().min(0).max(999).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: 'Provide at least one field to update' });

export const formFieldIdParamsSchema = z.object({ fieldId: z.string().uuid() });
export const eventIdFormFieldParamsSchema = z.object({ eventId: z.string().uuid(), fieldId: z.string().uuid() });
