import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { CORRECTION_TYPES } from './attendance.constants.js';

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const qrCheckinSchema = z
  .object({
    token: z.string().trim().min(10).max(200),
  })
  .strict();

export const manualCheckinSchema = z
  .object({
    registrationId: z.string().uuid(),
    reason: z.string().trim().min(5).max(300),
  })
  .strict();

export const correctionSchema = z
  .object({
    correctionType: z.enum(CORRECTION_TYPES),
    reason: z.string().trim().min(5).max(300),
    // EDIT only: the corrected values. Ignored for UNDO.
    method: z.enum(['QR', 'MANUAL']).optional(),
    checkedInAt: z
      .string()
      .datetime({ offset: true })
      .transform((v) => new Date(v))
      .optional(),
  })
  .strict();

export const attendanceIdParamsSchema = z.object({ id: z.string().uuid() });

export const listAttendanceQuerySchema = paginationQuerySchema.extend({
  method: z.enum(['QR', 'MANUAL']).optional(),
  q: z.string().trim().max(120).optional(),
});

export const attendanceLookupQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();
