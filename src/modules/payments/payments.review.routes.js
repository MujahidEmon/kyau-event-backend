import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  verifyPaymentSchema,
  rejectPaymentSchema,
  requestResubmissionSchema,
  reviewNoteSchema,
  submissionIdParamsSchema,
} from './payments.review.validation.js';
import * as controller from './payments.review.controller.js';

// Mounted under /payment-submissions.
export const paymentReviewRouter = Router();
paymentReviewRouter.use(authenticate());

// PY-11 — verify
paymentReviewRouter.post(
  '/:id/verify',
  validate({ params: submissionIdParamsSchema, body: verifyPaymentSchema }),
  policy('payment:verify', { scope: 'any' }),
  controller.verify,
);

// PY-12 — reject
paymentReviewRouter.post(
  '/:id/reject',
  validate({ params: submissionIdParamsSchema, body: rejectPaymentSchema }),
  policy('payment:reject', { scope: 'any' }),
  controller.reject,
);

// PY-13 — request resubmission
paymentReviewRouter.post(
  '/:id/request-resubmission',
  validate({ params: submissionIdParamsSchema, body: requestResubmissionSchema }),
  policy('payment:request_resubmission', { scope: 'any' }),
  controller.requestResubmission,
);

// PY-14 — internal note
paymentReviewRouter.post(
  '/:id/notes',
  validate({ params: submissionIdParamsSchema, body: reviewNoteSchema }),
  policy('payment:add_note', { scope: 'any' }),
  controller.addNote,
);

// Optional: move to UNDER_REVIEW
paymentReviewRouter.post(
  '/:id/under-review',
  validate({ params: submissionIdParamsSchema }),
  policy('payment:verify', { scope: 'any' }),
  controller.openReview,
);

// Review history for a submission
paymentReviewRouter.get(
  '/:id/reviews',
  validate({ params: submissionIdParamsSchema }),
  controller.listReviews,
);
