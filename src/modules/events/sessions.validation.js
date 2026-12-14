import { z } from 'zod';

/**
 * Validation for event sessions and speakers (PROJECT_CONTEXT §5.10, §5.11).
 *
 * Sessions are ordered sub-resources of an event; speakers are reusable across
 * events but linked per event (optionally per session) through `event_speakers`.
 */

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const sessionIdParamsSchema = z.object({ eventId: z.string().uuid(), sessionId: z.string().uuid() });
export const speakerIdParamsSchema = z.object({ eventId: z.string().uuid(), speakerId: z.string().uuid() });

const dateTime = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v));

export const createSessionSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(4000).optional(),
    startAt: dateTime,
    endAt: dateTime,
    venue: z.string().trim().max(200).optional(),
    orderIndex: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((d) => d.endAt.getTime() > d.startAt.getTime(), {
    message: 'endAt must be after startAt',
    path: ['endAt'],
  });

export const updateSessionSchema = z
  .object({
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    startAt: dateTime.optional(),
    endAt: dateTime.optional(),
    venue: z.string().trim().max(200).nullable().optional(),
    orderIndex: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update' })
  .refine(
    (d) => !d.startAt || !d.endAt || d.endAt.getTime() > d.startAt.getTime(),
    { message: 'endAt must be after startAt', path: ['endAt'] },
  );

export const createSpeakerSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    designation: z.string().trim().max(160).optional(),
    organization: z.string().trim().max(160).optional(),
    bio: z.string().trim().max(4000).optional(),
    photoMediaId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
  })
  .strict();

export const updateSpeakerSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    designation: z.string().trim().max(160).nullable().optional(),
    organization: z.string().trim().max(160).nullable().optional(),
    bio: z.string().trim().max(4000).nullable().optional(),
    photoMediaId: z.string().uuid().nullable().optional(),
    sessionId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update' });
