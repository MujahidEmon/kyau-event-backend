import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { REGISTRATION_STATUSES } from '../registrations/registrations.constants.js';

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const departmentIdParamsSchema = z.object({ departmentId: z.string().uuid() });

export const participantQuerySchema = paginationQuerySchema.extend({
  status: z.enum(REGISTRATION_STATUSES).optional(),
});
