import { z } from 'zod';

const reason = z.string().trim().min(5, 'A reason of at least 5 characters is required').max(500);

export const verifyPaymentSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
    // Explicit verifier action: when the registration is still PENDING, approve
    // it in the same transaction so verification can confirm the registration,
    // issue its ticket, and queue the ticket email. Default false preserves the
    // two-stage approval rule for plain verification.
    approvePending: z.boolean().optional(),
  })
  .strict()
  .default({});

const submissionId = z.string().uuid();

export const bulkVerifyPaymentsSchema = z
  .object({
    submissionIds: z.array(submissionId).min(1).max(500).optional(),
    allPending: z.boolean().optional(),
    note: z.string().trim().max(500).optional(),
    approvePending: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Boolean(data.allPending) !== Boolean(data.submissionIds?.length), {
    message: 'Provide either submissionIds or allPending, not both',
  });

export const rejectPaymentSchema = z.object({ reason }).strict();

export const requestResubmissionSchema = z.object({ reason }).strict();

export const reviewNoteSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();

export const submissionIdParamsSchema = z.object({ id: z.string().uuid() });
