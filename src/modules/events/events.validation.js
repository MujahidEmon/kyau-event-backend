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
  // Optional for university-owned events created by Admin/Super Admin.
  departmentId: z.string().uuid().nullable().optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE']).default('PRIVATE'),
  audience: z.enum(['UNIVERSITY', 'DEPARTMENT', 'DEPARTMENT_AND_GUESTS']).default('UNIVERSITY'),
  // Free-text fallback for off-campus or unmanaged locations.
  venue: z.string().trim().max(200).optional(),
  // A managed room from the Venue catalogue. Booking the room is a separate
  // request/approval workflow (see the venues module); setting it on the event
  // only records the intended/preferred room.
  venueId: z.string().uuid().optional(),
  timezone: z.string().trim().max(64).default('Asia/Dhaka'),
  startAt: isoDate,
  endAt: isoDate,
  registrationOpenAt: isoDate,
  registrationCloseAt: isoDate,
  capacity: z.coerce.number().int().min(1).max(1_000_000),
  requiresApproval: z.coerce.boolean(),
  // Accepted so older clients keep working, but there is no waiting list.
  allowWaitlist: z.any().transform(() => false).default(false),
  facultyRegistrationEnabled: z.coerce.boolean().default(false),
  studentsMustRegister: z.coerce.boolean().default(true),
  attendanceMandatory: z.coerce.boolean().default(false),
  coverMediaId: z.string().uuid().optional(),
  contactEmail: z.string().email().max(254).optional(),
  contactPhone: z.string().trim().max(20).optional(),
};

/**
 * Date/deadline integrity (§5.4):
 *   endAt > startAt
 *   registrationCloseAt <= startAt
 *   registrationOpenAt < registrationCloseAt
 *
 * Defensive: zod v4 may run this refinement even when an individual field
 * failed to parse, in which case the value is still a raw string. Only compare
 * values that are actually Dates.
 */
const asDate = (v) => (v instanceof Date && !Number.isNaN(v.getTime()) ? v : null);

function refineWindow(data, ctx) {
  const startAt = asDate(data.startAt);
  const endAt = asDate(data.endAt);
  const registrationOpenAt = asDate(data.registrationOpenAt);
  const registrationCloseAt = asDate(data.registrationCloseAt);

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
//
// NOTE: the create-only `.default()` values must be stripped here. Wrapping a
// defaulted field in `.optional()` still applies the default, so a PATCH body of
// `{}` would silently reset visibility/audience/timezone. We therefore build the
// update schema from defaultless variants.
const updateEventFields = {
  ...Object.fromEntries(
    Object.entries(baseEventFields).map(([key, schema]) => [
      key,
      // `.default(...)` produces a ZodDefault; unwrap it before making optional.
      schema.def?.innerType ? schema.def.innerType.optional() : schema.optional(),
    ]),
  ),
  // Clearing the venue on an existing event sends null/empty string.
  venue: z.string().trim().max(200).nullable().optional(),
  venueId: z.string().uuid().nullable().optional(),
  // Null clears an optional value.
  coverMediaId: z.string().uuid().nullable().optional(),
  contactEmail: z.string().email().max(254).nullable().optional(),
  contactPhone: z.string().trim().max(20).nullable().optional(),
};

const updateEventObject = z
  .object(updateEventFields)
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: 'Provide at least one field to update' });

export const updateEventSchema = updateEventObject.superRefine(refineWindow);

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
  endsAfter: isoDate.optional(),
  availability: z.enum(['has_capacity']).optional(),
});

export const statusHistoryQuerySchema = paginationQuerySchema;
