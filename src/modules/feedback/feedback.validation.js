import { z } from 'zod';

export const QUESTION_TYPES = ['RATING', 'TEXT', 'SINGLE_CHOICE', 'MULTI_CHOICE'];

export const eventIdParamsSchema = z.object({ eventId: z.string().uuid() });

const questionSchema = z
  .object({
    label: z.string().trim().min(2).max(300),
    questionType: z.enum(QUESTION_TYPES),
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    isRequired: z.boolean().default(false),
    orderIndex: z.number().int().min(0).max(999).default(0),
  })
  .strict()
  .superRefine((data, ctx) => {
    const needsOptions = ['SINGLE_CHOICE', 'MULTI_CHOICE'].includes(data.questionType);
    if (needsOptions && (!data.options || data.options.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Choice questions require options' });
    }
    if (!needsOptions && data.options) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Options are only valid for choice questions' });
    }
  });

export const upsertFormSchema = z
  .object({
    isEnabled: z.boolean().default(true),
    questions: z.array(questionSchema).min(1).max(50),
  })
  .strict();

const answerSchema = z
  .object({
    questionId: z.string().uuid(),
    rating: z.number().int().min(1).max(5).optional(),
    value: z.string().max(5000).nullable().optional(),
    valueJson: z.any().optional(),
  })
  .strict()
  .refine((a) => a.rating !== undefined || a.value !== undefined || a.valueJson !== undefined, {
    message: 'Each answer needs a rating, value or valueJson',
  });

export const submitFeedbackSchema = z
  .object({
    answers: z.array(answerSchema).min(1).max(50),
  })
  .strict();
