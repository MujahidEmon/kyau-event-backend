// Thin re-exports so the unit test exercises the real constants and the real
// confirmation predicate (no duplicated logic in tests).
export {
  canPaymentTransition,
  nextPaymentStatus,
  DECISION_ACTION,
  PAYMENT_STATUSES,
} from '../../src/modules/payments/payments.review.constants.js';

import { isConfirmationSatisfied } from '../../src/modules/registrations/registrations.constants.js';

/** True when the payment status alone satisfies the payment half of confirmation. */
export function reviewPaymentStatusOnly(status) {
  return isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: status });
}
