import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { VENUE_STATUSES, VENUE_ALLOCATION_STATUSES } from './venues.constants.js';

const isoDate = z
  .string()
  .datetime({ offset: true, message: 'Must be an ISO-8601 timestamp' })
  .transform((value) => new Date(value));

// ---------------------------------------------------------------------------
// Venue catalogue (Super Admin manages, everyone with venue:read lists)
// ---------------------------------------------------------------------------

export const createVenueSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    location: z.string().trim().max(240).optional(),
    capacity: z.coerce.number().int().min(1).max(1_000_000).optional(),
    description: z.string().trim().max(2000).optional(),
    // null/omitted = university-wide room (e.g. Main Auditorium).
    departmentId: z.string().uuid().nullable().optional(),
    status: z.enum(VENUE_STATUSES).default('ACTIVE'),
  })
  .strict();

export const updateVenueSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    location: z.string().trim().max(240).nullable().optional(),
    capacity: z.coerce.number().int().min(1).max(1_000_000).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    departmentId: z.string().uuid().nullable().optional(),
    status: z.enum(VENUE_STATUSES).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: 'Provide at least one field to update' });

export const listVenuesQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  departmentId: z.string().uuid().optional(),
  status: z.enum(VENUE_STATUSES).optional(),
  // Only rooms that have no approved booking overlapping the requested window.
  availableFrom: isoDate.optional(),
  availableTo: isoDate.optional(),
});

export const venueIdParamsSchema = z.object({ id: z.string().uuid() });

export const venueScheduleQuerySchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Allocation requests
// ---------------------------------------------------------------------------

/** Body for a department requesting a room for one of its events. */
export const createAllocationSchema = z
  .object({
    venueId: z.string().uuid(),
    // Optional explicit booking window; defaults to the event's own window.
    startAt: isoDate.optional(),
    endAt: isoDate.optional(),
    purpose: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(
    (data) => (data.startAt && data.endAt ? data.endAt.getTime() > data.startAt.getTime() : true),
    { message: 'endAt must be after startAt', path: ['endAt'] },
  );

export const reviewAllocationSchema = z
  .object({
    // Required when rejecting; optional note when approving.
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const rejectAllocationSchema = z
  .object({
    note: z.string().trim().min(3).max(500),
  })
  .strict();

export const cancelAllocationSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const eventAllocationParamsSchema = z.object({
  eventId: z.string().uuid(),
  allocationId: z.string().uuid(),
});

export const allocationOnlyParamsSchema = z.object({ allocationId: z.string().uuid() });

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const allocationIdParamsSchema = z.object({ allocationId: z.string().uuid() });

export const listAllocationsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(VENUE_ALLOCATION_STATUSES).optional(),
  venueId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
});

export const availabilityQuerySchema = z.object({
  venueId: z.string().uuid(),
  from: isoDate,
  to: isoDate,
});
