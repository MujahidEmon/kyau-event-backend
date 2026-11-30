import { describe, it, expect } from 'vitest';
import {
  canRegistrationTransition,
  isConfirmationSatisfied,
  initialStatusFor,
  initialPaymentStatusFor,
  CAPACITY_HOLDING_STATUSES,
} from '../src/modules/registrations/registrations.constants.js';
import {
  createRegistrationSchema,
  createFormFieldSchema,
  rejectRegistrationSchema,
} from '../src/modules/registrations/registrations.validation.js';

describe('registration transition table (STATE-TRANSITIONS §2.2)', () => {
  const legal = [
    ['approve', 'PENDING', 'APPROVED'],
    ['approve', 'WAITLISTED', 'APPROVED'],
    ['reject', 'PENDING', 'REJECTED'],
    ['reject', 'WAITLISTED', 'REJECTED'],
    ['waitlist', 'PENDING', 'WAITLISTED'],
    ['confirm', 'APPROVED', 'CONFIRMED'],
    ['cancel', 'PENDING', 'CANCELLED'],
    ['cancel', 'APPROVED', 'CANCELLED'],
    ['cancel', 'CONFIRMED', 'CANCELLED'],
    ['withdraw', 'APPROVED', 'WITHDRAWN'],
    ['withdraw', 'CONFIRMED', 'WITHDRAWN'],
  ];
  for (const [action, from, to] of legal) {
    it(`allows ${action}: ${from}`, () => {
      expect(canRegistrationTransition(action, from)).toBe(true);
      expect(to).toBeTruthy();
    });
  }

  const illegal = [
    ['approve', 'APPROVED'],
    ['approve', 'CONFIRMED'],
    ['approve', 'REJECTED'],
    ['confirm', 'PENDING'],
    ['confirm', 'CONFIRMED'],
    ['cancel', 'REJECTED'],
    ['cancel', 'CANCELLED'],
    ['cancel', 'WITHDRAWN'],
    ['withdraw', 'PENDING'],
    ['waitlist', 'APPROVED'],
    ['unknown', 'PENDING'],
  ];
  for (const [action, from] of illegal) {
    it(`rejects ${action}: ${from}`, () => {
      expect(canRegistrationTransition(action, from)).toBe(false);
    });
  }
});

describe('confirmation predicate (the key invariant)', () => {
  it('confirms only when APPROVED and payment satisfied', () => {
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'VERIFIED' })).toBe(true);
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'WAIVED' })).toBe(true);
  });

  it('does NOT confirm when payment is satisfied but registration is not approved', () => {
    expect(isConfirmationSatisfied({ status: 'PENDING', paymentStatus: 'VERIFIED' })).toBe(false);
    expect(isConfirmationSatisfied({ status: 'WAITLISTED', paymentStatus: 'VERIFIED' })).toBe(false);
    expect(isConfirmationSatisfied({ status: 'REJECTED', paymentStatus: 'VERIFIED' })).toBe(false);
  });

  it('does NOT confirm when approved but payment is not satisfied', () => {
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'UNPAID' })).toBe(false);
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'SUBMITTED' })).toBe(false);
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'REJECTED' })).toBe(false);
    expect(isConfirmationSatisfied({ status: 'APPROVED', paymentStatus: 'RESUBMISSION_REQUIRED' })).toBe(false);
  });

  it('handles an already-confirmed registration idempotently', () => {
    expect(isConfirmationSatisfied({ status: 'CONFIRMED', paymentStatus: 'VERIFIED' })).toBe(true);
  });
});

describe('initial status per event policy', () => {
  it('is PENDING when the event requires approval', () => {
    expect(initialStatusFor({ requiresApproval: true })).toBe('PENDING');
  });

  it('is APPROVED when the event auto-approves', () => {
    expect(initialStatusFor({ requiresApproval: false })).toBe('APPROVED');
  });

  it('payment is WAIVED for free events and UNPAID for paid events', () => {
    expect(initialPaymentStatusFor({}, null)).toBe('WAIVED');
    expect(initialPaymentStatusFor({}, { isPaid: false })).toBe('WAIVED');
    expect(initialPaymentStatusFor({}, { isPaid: true })).toBe('UNPAID');
  });
});

describe('capacity-holding statuses', () => {
  it('are PENDING, APPROVED, CONFIRMED', () => {
    expect(CAPACITY_HOLDING_STATUSES).toEqual(['PENDING', 'APPROVED', 'CONFIRMED']);
    expect(CAPACITY_HOLDING_STATUSES.includes('WAITLISTED')).toBe(false);
    expect(CAPACITY_HOLDING_STATUSES.includes('CANCELLED')).toBe(false);
  });
});

describe('createRegistrationSchema', () => {
  it('accepts empty answers (no custom fields)', () => {
    expect(createRegistrationSchema.safeParse({}).success).toBe(true);
  });

  it('accepts answers with value or valueJson', () => {
    const res = createRegistrationSchema.safeParse({
      answers: [
        { formFieldId: '11111111-1111-1111-1111-111111111111', value: 'Computer Science' },
        { formFieldId: '22222222-2222-2222-2222-222222222222', valueJson: ['AI', 'Robotics'] },
      ],
    });
    expect(res.success).toBe(true);
  });

  it('rejects an answer with neither value nor valueJson', () => {
    const res = createRegistrationSchema.safeParse({
      answers: [{ formFieldId: '11111111-1111-1111-1111-111111111111' }],
    });
    expect(res.success).toBe(false);
  });

  it('IGNORES/rejects a client-supplied userId (no mass assignment)', () => {
    const res = createRegistrationSchema.safeParse({
      userId: '99999999-9999-9999-9999-999999999999',
    });
    expect(res.success).toBe(false);
  });

  it('rejects a non-uuid formFieldId', () => {
    const res = createRegistrationSchema.safeParse({ answers: [{ formFieldId: 'x', value: 'y' }] });
    expect(res.success).toBe(false);
  });
});

describe('createFormFieldSchema', () => {
  it('requires options for SELECT fields', () => {
    expect(createFormFieldSchema.safeParse({ label: 'Dept', fieldType: 'SELECT' }).success).toBe(false);
    expect(
      createFormFieldSchema.safeParse({ label: 'Dept', fieldType: 'SELECT', options: ['CSE', 'EEE'] }).success,
    ).toBe(true);
  });

  it('rejects options on non-select fields', () => {
    expect(
      createFormFieldSchema.safeParse({ label: 'Name', fieldType: 'TEXT', options: ['a'] }).success,
    ).toBe(false);
  });

  it('accepts a basic required text field', () => {
    expect(
      createFormFieldSchema.safeParse({ label: 'Full name', fieldType: 'TEXT', isRequired: true }).success,
    ).toBe(true);
  });
});

describe('rejectRegistrationSchema', () => {
  it('requires a non-trivial reason', () => {
    expect(rejectRegistrationSchema.safeParse({ reason: '' }).success).toBe(false);
    expect(rejectRegistrationSchema.safeParse({ reason: 'duplicate' }).success).toBe(true);
  });
});
