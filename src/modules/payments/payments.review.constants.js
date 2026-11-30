/**
 * Payment review lifecycle. Mirrors docs/STATE-TRANSITIONS.md §3.
 *
 * Submission-level and registration-level payment status move together; the
 * PaymentReview rows are append-only history.
 */
export const PAYMENT_STATUSES = Object.freeze([
  'UNPAID',
  'WAIVED',
  'SUBMITTED',
  'UNDER_REVIEW',
  'VERIFIED',
  'REJECTED',
  'RESUBMISSION_REQUIRED',
  'REFUNDED',
]);

/** action → { from: string[], to: string } (registration-level payment status) */
export const PAYMENT_TRANSITIONS = Object.freeze({
  openReview: { from: ['SUBMITTED'], to: 'UNDER_REVIEW' },
  verify: { from: ['SUBMITTED', 'UNDER_REVIEW'], to: 'VERIFIED' },
  reject: { from: ['SUBMITTED', 'UNDER_REVIEW'], to: 'REJECTED' },
  requestResubmission: { from: ['SUBMITTED', 'UNDER_REVIEW'], to: 'RESUBMISSION_REQUIRED' },
  refund: { from: ['VERIFIED', 'REFUNDED'], to: 'REFUNDED' },
});

export function canPaymentTransition(action, fromStatus) {
  const rule = PAYMENT_TRANSITIONS[action];
  return Boolean(rule && rule.from.includes(fromStatus));
}

export function nextPaymentStatus(action) {
  return PAYMENT_TRANSITIONS[action]?.to ?? null;
}

/** Map a review decision to the payment-transition action it performs. */
export const DECISION_ACTION = Object.freeze({
  VERIFY: 'verify',
  REJECT: 'reject',
  REQUEST_RESUBMISSION: 'requestResubmission',
});

/** Statuses that are final for review purposes (no further decisions). */
export const REVIEW_SETTLED_STATUSES = Object.freeze(['VERIFIED', 'REFUNDED']);
