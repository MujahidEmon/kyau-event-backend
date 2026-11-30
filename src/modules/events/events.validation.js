import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { EVENT_STATUSES } from './events.constants.js';

const isoDate = z
  .string()
  .datetime({ offset: true, message: 'Must be an ISO-8601 timestamp' })
  .transform((value) => new Date(value));

const baseEventFields = {
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(1).max(20000),
  categoryId: z.string().uuid(),
  departmentId: z.string().uuid(),
  visibility: z.enum(['PUBLIC', 'PRIVATE']).default('PRIVATE'),
  audience: z.enum(['UNIVERSITY', 'DEPARTMENT', 'DEPARTMENT_AND_GUESTS']).default('UNIVERSITY'),
  venue: z.string().trim().max(200).optional(),
  timezone: z.string().trim().max(64).default('Asia/Dhaka'),
  startAt: isoDate,
  endAt: isoDate,
  registrationOpenAt: isoDate,
  registrationCloseAt: isoDate,
  capacity: z.coerce.number().int().min(0).max(1_000_000),
  requiresApproval: z.coerce.boolean(),
  coverMediaId: z.string().uuid().optional(),
  contactEmail: z.string().email().max(254).optional(),
  contactPhone: z.string().trim().max(20).optional(),
};

/**
 * Date/deadline integrity (§5.4):
 *   endAt > startAt
 *   registrationCloseAt <= startAt
 *   registrationOpenAt < registrationCloseAt
 */
function refineWindow(data, ctx) {
  const { startAt, endAt, registrationOpenAt, registrationCloseAt } = data;
  if (startAt && endAt && endAt.getTime() <= startAt.getTime()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endAt'], message: 'endAt must be after startAt' });
  }
  if (startAt && registrationCloseAt && registrationCloseAt.getTime() > startAt.getTime()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['registrationCloseAt'],
      message: 'registrationCloseAt must be on or before startAt',
    });
  }
  if (registrationOpenAt && registrationCloseAt && registrationOpenAt.getTime() >= registrationCloseAt.getTime()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['registrationCloseAt'],
      message: 'registrationCloseAt must be after registrationOpenAt',
    });
  }
}

export const createEventSchema = z.object(baseEventFields).strict().superRefine(refineWindow);

// Update: all fields optional, but window rules still apply when provided.
export const updateEventSchema = z
  .object({
    ...Object.fromEntries(
      Object.entries(baseEventFields).map(([key, schema]) => [key, schema.optional()]),
    ),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Object.keys(data).length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Provide at least one field to update' });
    }
    refineWindow(data, ctx);
  });

export const rejectEventSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

export const approveEventSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

export const cancelEventSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

export const registrationWindowSchema = z
  .object({
    registrationOpenAt: isoDate.optional(),
    registrationCloseAt: isoDate,
  })
  .superRefine((data, ctx) => {
    if (data.registrationOpenAt && data.registrationOpenAt.getTime() >= data.registrationCloseAt.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['registrationCloseAt'],
        message: 'registrationCloseAt must be after registrationOpenAt',
      });
    }
  });

export const eventIdParamsSchema = z.object({ id: z.string().uuid() });

export const listEventsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  categoryId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  status: z.enum(EVENT_STATUSES).optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
  startAfter: isoDate.optional(),
  startBefore: isoDate.optional(),
  availability: z.enum(['has_capacity']).optional(),
});

export const statusHistoryQuerySchema = paginationQuerySchema;
