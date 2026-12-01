import { z } from 'zod';

const isoDate = z
  .string()
  .datetime({ offset: true, message: 'Must be an ISO-8601 timestamp' })
  .transform((v) => new Date(v));

export const upsertTourSchema = z
  .object({
    destination: z.string().trim().min(2).max(200),
    description: z.string().trim().max(5000).optional(),
    consentRequired: z.boolean().default(false),
    // MVP supports a single primary supervisor (see docs; multiple supervisors
    // is post-MVP — the schema has one pair of columns).
    supervisorName: z.string().trim().max(120).optional(),
    supervisorContact: z.string().trim().max(120).optional(),
  })
  .strict();

export const itineraryItemSchema = z
  .object({
    activity: z.string().trim().min(1).max(200),
    location: z.string().trim().max(200).optional(),
    startAt: isoDate.optional(),
    orderIndex: z.number().int().min(0).max(999).default(0),
  })
  .strict();

export const tourGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    capacity: z.number().int().min(0).max(10000).optional(),
    vehicleInfo: z.string().trim().max(300).optional(),
  })
  .strict();

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const itemIdParamsSchema = z.object({ eventId: z.string().uuid(), itemId: z.string().uuid() });
export const groupIdParamsSchema = z.object({ eventId: z.string().uuid(), groupId: z.string().uuid() });
