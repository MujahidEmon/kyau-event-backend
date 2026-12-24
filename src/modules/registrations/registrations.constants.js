/**
 * Registration lifecycle: single source of truth.
 * Mirrors docs/STATE-TRANSITIONS.md §2.
 */
export const REGISTRATION_STATUSES = Object.freeze([
  'PENDING',
  'APPROVED',
  'CONFIRMED',
  'REJECTED',
  'WAITLISTED',
  'CANCELLED',
  'WITHDRAWN',
]);

/** Statuses that occupy a capacity slot. */
export const CAPACITY_HOLDING_STATUSES = Object.freeze(['PENDING', 'APPROVED', 'CONFIRMED']);

/** Statuses that release capacity when left. */
export const RELEASES_CAPACITY = Object.freeze(['PENDING', 'APPROVED', 'CONFIRMED', 'WAITLISTED']);

/**
 * This version has no waiting list and no participant cancellation. WAITLISTED
 * and WITHDRAWN remain only so older rows stay readable; CANCELLED is set when
 * staff cancel a whole event.
 *
 * action → { from: string[], to: string }
 */
export const REGISTRATION_TRANSITIONS = Object.freeze({
  approve: { from: ['PENDING', 'WAITLISTED'], to: 'APPROVED' },
  reject: { from: ['PENDING', 'APPROVED', 'WAITLISTED'], to: 'REJECTED' },
  confirm: { from: ['APPROVED'], to: 'CONFIRMED' },
});

export function canRegistrationTransition(action, fromStatus) {
  const rule = REGISTRATION_TRANSITIONS[action];
  return Boolean(rule && rule.from.includes(fromStatus));
}

/**
 * The ONLY place the confirmation predicate is expressed.
 *
 * A registration is CONFIRMED only when it is APPROVED (or was auto-approved)
 * AND payment is satisfied (VERIFIED for paid events, WAIVED for free).
 * Neither condition implies the other.
 */
export function isConfirmationSatisfied({ status, paymentStatus }) {
  const registrationApproved = status === 'APPROVED' || status === 'CONFIRMED';
  const paymentSatisfied = paymentStatus === 'VERIFIED' || paymentStatus === 'WAIVED';
  return registrationApproved && paymentSatisfied;
}

/**
 * Initial status for a new registration, per the event's approval policy
 * (`events.requiresApproval`). This is the approved per-event mechanism (D-6 is
 * expressed as an event flag rather than a global rule).
 */
export function initialStatusFor(event) {
  return event.requiresApproval ? 'PENDING' : 'APPROVED';
}

/** Initial payment status: free events are WAIVED, paid events UNPAID. */
export function initialPaymentStatusFor(event, paymentConfig) {
  if (!paymentConfig || !paymentConfig.isPaid) return 'WAIVED';
  return 'UNPAID';
}
