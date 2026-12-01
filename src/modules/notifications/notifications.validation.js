import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const notificationIdParamsSchema = z.object({ id: z.string().uuid() });

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  read: z.enum(['true', 'false']).optional(),
  type: z.string().trim().max(60).optional(),
});

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

export const createAnnouncementSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    body: z.string().trim().min(1).max(5000),
  })
  .strict();

export const announcementIdParamsSchema = z.object({ id: z.string().uuid() });
