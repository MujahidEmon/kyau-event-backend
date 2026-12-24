import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { PAYMENT_METHODS } from './payments.reference.js';

const isoDate = z
  .string()
  .datetime({ offset: true, message: 'Must be an ISO-8601 timestamp' })
  .transform((v) => new Date(v));

const money = z
  .coerce.number()
  .nonnegative()
  .max(1_000_000, 'Amount is too large')
  .refine((v) => Number.isFinite(v), 'Invalid amount');

// A submitted payment amount must be strictly positive.
const positiveMoney = money.refine((v) => v > 0, 'Amount must be greater than 0');

// --- Event payment configuration -------------------------------------------

export const putPaymentConfigSchema = z
  .object({
    isPaid: z.boolean(),
    feeAmount: money.default(0),
    currency: z.enum(['BDT']).default('BDT'),
    paymentDeadline: isoDate.optional(),
    proofRequired: z.boolean().default(true),
    instructions: z.string().trim().max(2000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.isPaid && data.feeAmount <= 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['feeAmount'], message: 'A paid event needs a fee greater than 0' });
    }
    if (!data.isPaid && data.feeAmount !== 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['feeAmount'], message: 'A free event must have a fee of 0' });
    }
  });

export const methodAccountSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    receiverAccount: z.string().trim().min(4).max(60),
    accountType: z.enum(['PERSONAL', 'MERCHANT', 'AGENT', 'BANK_ACCOUNT']).optional(),
    isEnabled: z.boolean().default(true),
    instructions: z.string().trim().max(500).optional(),
  })
  .strict();

export const updateMethodAccountSchema = methodAccountSchema.partial().strict().refine(
  (data) => Object.keys(data).length > 0,
  { message: 'Provide at least one field to update' },
);

// --- Participant submission -------------------------------------------------

export const submitPaymentSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS).optional(),
    amount: positiveMoney,
    senderAccount: z.string().trim().min(4).max(60).optional(),
    receiverAccount: z.string().trim().min(4).max(60).optional(),
    reference: z.string().trim().min(4).max(80).optional(),
    paidAt: isoDate.optional(),
    proofMediaId: z.string().uuid().optional(),
    note: z.string().trim().max(500).optional(),
    // Manual-payment flow: the participant sends payment details as a message
    // (guided by the event's payment instructions), stored as the submission note.
    // The transaction reference is still required: it is what detects reuse.
    paymentInfo: z.string().trim().min(3).max(2000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.method && !data.paymentInfo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['method'],
        message: 'Payment method is required',
      });
    }
    if (!data.reference) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reference'],
        message: 'Enter the transaction ID (TrxID) of your payment',
      });
    }
  });

export const submissionNoteSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });
export const registrationIdParamsSchema = z.object({ id: z.string().uuid() });
export const submissionIdParamsSchema = z.object({ id: z.string().uuid() });
export const configAccountParamsSchema = z.object({
  configId: z.string().uuid(),
  accountId: z.string().uuid(),
});

export const listSubmissionsQuerySchema = paginationQuerySchema.extend({
  status: z
    .enum(['UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED'])
    .optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  q: z.string().trim().max(120).optional(),
});
