import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { REGISTRATION_STATUSES } from '../registrations/registrations.constants.js';
import { PAYMENT_STATUSES } from '../payments/payments.review.constants.js';

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const departmentIdParamsSchema = z.object({ departmentId: z.string().uuid() });

export const participantQuerySchema = paginationQuerySchema.extend({
  status: z.enum(REGISTRATION_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  q: z.string().trim().max(120).optional(),
});
