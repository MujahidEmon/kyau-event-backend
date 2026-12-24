import { describe, it, expect } from 'vitest';
import {
  canPaymentTransition,
  nextPaymentStatus,
  DECISION_ACTION,
  PAYMENT_STATUSES,
  reviewPaymentStatusOnly,
} from './support/payment-review.helpers.js';
import {
  verifyPaymentSchema,
  bulkVerifyPaymentsSchema,
  rejectPaymentSchema,
  requestResubmissionSchema,
  reviewNoteSchema,
} from '../src/modules/payments/payments.review.validation.js';

describe('payment transition table (STATE-TRANSITIONS §3.3)', () => {
  const legal = [
    ['openReview', 'SUBMITTED', 'UNDER_REVIEW'],
    ['verify', 'SUBMITTED', 'VERIFIED'],
    ['verify', 'UNDER_REVIEW', 'VERIFIED'],
    ['reject', 'SUBMITTED', 'REJECTED'],
    ['reject', 'UNDER_REVIEW', 'REJECTED'],
    ['requestResubmission', 'SUBMITTED', 'RESUBMISSION_REQUIRED'],
    ['requestResubmission', 'UNDER_REVIEW', 'RESUBMISSION_REQUIRED'],
  ];
  for (const [action, from, to] of legal) {
    it(`allows ${action}: ${from} → ${to}`, () => {
      expect(canPaymentTransition(action, from)).toBe(true);
      expect(nextPaymentStatus(action)).toBe(to);
    });
  }

  const illegal = [
    ['verify', 'VERIFIED'],
    ['verify', 'UNPAID'],
    ['verify', 'WAIVED'],
    ['reject', 'VERIFIED'],
    ['reject', 'REJECTED'],
    ['requestResubmission', 'VERIFIED'],
    ['openReview', 'VERIFIED'],
    ['unknown', 'SUBMITTED'],
  ];
  for (const [action, from] of illegal) {
    it(`rejects ${action}: ${from}`, () => {
      expect(canPaymentTransition(action, from)).toBe(false);
    });
  }

  it('exposes all documented statuses', () => {
    expect(PAYMENT_STATUSES).toEqual([
      'UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED',
    ]);
  });
});

describe('decision → action mapping', () => {
  it('maps review decisions to transitions', () => {
    expect(DECISION_ACTION.VERIFY).toBe('verify');
    expect(DECISION_ACTION.REJECT).toBe('reject');
    expect(DECISION_ACTION.REQUEST_RESUBMISSION).toBe('requestResubmission');
  });
});

describe('review payload validation', () => {
  it('reject/request-resubmission require a reason of at least 5 chars', () => {
    expect(rejectPaymentSchema.safeParse({ reason: 'no' }).success).toBe(false);
    expect(rejectPaymentSchema.safeParse({ reason: 'invalid trx id' }).success).toBe(true);
    expect(requestResubmissionSchema.safeParse({}).success).toBe(false);
    expect(requestResubmissionSchema.safeParse({ reason: 'please resubmit proof' }).success).toBe(true);
  });

  it('verify accepts an optional note', () => {
    expect(verifyPaymentSchema.safeParse({}).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ note: 'checked' }).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ decision: 'VERIFY' }).success).toBe(false);
  });

  it('verify accepts an explicit approvePending flag only as a boolean', () => {
    expect(verifyPaymentSchema.safeParse({ approvePending: true }).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ approvePending: false }).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ approvePending: 'yes' }).success).toBe(false);
  });

  it('bulk verify requires either submissionIds or allPending, not both', () => {
    const uuid = '11111111-1111-4111-8111-111111111111';
    expect(bulkVerifyPaymentsSchema.safeParse({ submissionIds: [uuid] }).success).toBe(true);
    expect(bulkVerifyPaymentsSchema.safeParse({ allPending: true, approvePending: true }).success).toBe(true);
    expect(bulkVerifyPaymentsSchema.safeParse({}).success).toBe(false);
    expect(bulkVerifyPaymentsSchema.safeParse({ allPending: false }).success).toBe(false);
    expect(bulkVerifyPaymentsSchema.safeParse({ submissionIds: [uuid], allPending: true }).success).toBe(false);
    expect(bulkVerifyPaymentsSchema.safeParse({ submissionIds: [] }).success).toBe(false);
    expect(bulkVerifyPaymentsSchema.safeParse({ submissionIds: ['not-a-uuid'] }).success).toBe(false);
  });

  it('note requires content', () => {
    expect(reviewNoteSchema.safeParse({ note: '' }).success).toBe(false);
    expect(reviewNoteSchema.safeParse({ note: 'looks right' }).success).toBe(true);
  });
});

// Guard against accidental un-confirmation logic appearing in helpers.
describe('review helper sanity', () => {
  it('never treats a non-VERIFIED payment as confirmable', () => {
    for (const status of ['UNPAID', 'SUBMITTED', 'UNDER_REVIEW', 'REJECTED', 'RESUBMISSION_REQUIRED']) {
      expect(reviewPaymentStatusOnly(status)).toBe(false);
    }
    expect(reviewPaymentStatusOnly('VERIFIED')).toBe(true);
    expect(reviewPaymentStatusOnly('WAIVED')).toBe(true);
  });
});
