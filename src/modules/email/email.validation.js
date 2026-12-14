import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const listDeliveriesQuerySchema = paginationQuerySchema;
