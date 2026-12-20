import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';

export const notificationIdParamsSchema = z.object({ id: z.string().uuid() });

const expoPushTokenSchema = z
  .string()
  .trim()
  .min(10)
  .max(255)
  .regex(/^Expo(nent)?PushToken\[[^\]\s]+\]$/, 'Invalid Expo push token');

export const registerPushTokenSchema = z
  .object({
    token: expoPushTokenSchema,
    platform: z.enum(['ANDROID', 'IOS']),
    deviceId: z.string().trim().min(1).max(160).optional(),
    appVersion: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const unregisterPushTokenSchema = z
  .object({
    token: expoPushTokenSchema,
  })
  .strict();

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
