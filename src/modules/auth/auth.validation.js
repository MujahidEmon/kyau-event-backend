import { z } from 'zod';

export const loginSchema = z
  .object({
    email: z.string().trim().email().max(254).optional(),
    studentId: z.string().trim().min(1).max(64).optional(),
    password: z.string().min(8).max(128),
  })
  .refine((data) => Boolean(data.email) !== Boolean(data.studentId), {
    message: 'Provide exactly one of email or studentId',
    path: ['email'],
  });

export const refreshSchema = z.object({
  refreshToken: z.string().min(20).max(512),
});

export const logoutSchema = z
  .object({
    refreshToken: z.string().min(20).max(512).optional(),
  })
  .default({});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(8).max(128),
    newPassword: z.string().min(8).max(128),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must differ from the current password',
    path: ['newPassword'],
  });

export const registerSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254).optional(),
    studentId: z.string().trim().min(1).max(64).optional(),
    phone: z.string().trim().min(6).max(20).optional(),
    departmentId: z.string().uuid().optional(),
    password: z.string().min(8).max(128),
  })
  .strict()
  .refine((data) => Boolean(data.email) !== Boolean(data.studentId), {
    message: 'Provide exactly one of email or studentId',
    path: ['email'],
  });

export const resetPasswordSchema = z
  .object({
    token: z.string().min(20).max(512),
    newPassword: z.string().min(8).max(128),
  })
  .strict();
