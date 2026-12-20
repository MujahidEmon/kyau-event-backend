import { z } from 'zod';

const reason = z.string().trim().min(5, 'A reason of at least 5 characters is required').max(500);

export const verifyPaymentSchema = z
  .object({ note: z.string().trim().max(500).optional() })
  .strict()
  .default({});

export const rejectPaymentSchema = z.object({ reason }).strict();

export const requestResubmissionSchema = z.object({ reason }).strict();

export const reviewNoteSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();

export const submissionIdParamsSchema = z.object({ id: z.string().uuid() });
