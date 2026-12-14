import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const registrationIdParamsSchema = z.object({ id: z.string().uuid() });
export const certificateIdParamsSchema = z.object({ id: z.string().uuid() });
export const verifyParamsSchema = z.object({ code: z.string().trim().min(8).max(200) });

export const certificateConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    title: z.string().trim().min(2).max(200),
    bodyTemplate: z.string().trim().max(2000).optional(),
    minAttendancePercentage: z.number().int().min(0).max(100).default(0),
  })
  .strict();

export const revokeCertificateSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const listCertificatesQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['ACTIVE', 'REVOKED']).optional(),
});
