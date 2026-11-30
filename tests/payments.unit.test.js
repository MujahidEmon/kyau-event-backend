import { describe, it, expect } from 'vitest';
import { normalizeReference, isValidReference, PAYMENT_METHODS } from '../src/modules/payments/payments.reference.js';
import { putPaymentConfigSchema, submitPaymentSchema, methodAccountSchema } from '../src/modules/payments/payments.validation.js';
import { validateUpload, ALLOWED_MIME_TYPES, MAX_UPLOAD_BYTES } from '../src/modules/media/media.provider.js';

describe('reference normalization (provider-aware strategy)', () => {
  it('uppercases, trims, and strips separators', () => {
    expect(normalizeReference('  8n7a2-bxyz ')).toBe('8N7A2BXYZ');
    expect(normalizeReference('TRX_123.456')).toBe('TRX123456');
    expect(normalizeReference('abc 123')).toBe('ABC123');
  });

  it('is idempotent', () => {
    const once = normalizeReference(' trx-99  ');
    expect(normalizeReference(once)).toBe(once);
  });

  it('handles non-strings safely', () => {
    expect(normalizeReference(null)).toBe('');
    expect(normalizeReference(undefined)).toBe('');
    expect(normalizeReference(12345)).toBe('');
  });

  it('validates normalized references', () => {
    expect(isValidReference('8N7A2BXYZ')).toBe(true);
    expect(isValidReference('A1')).toBe(false); // too short
    expect(isValidReference('HAS SPACE')).toBe(false); // non-normalized
    expect(isValidReference('X'.repeat(65))).toBe(false);
  });

  it('exposes the five approved methods', () => {
    expect(PAYMENT_METHODS).toEqual(['BKASH', 'NAGAD', 'ROCKET', 'OTHER_MFS', 'BANK']);
  });
});

describe('putPaymentConfigSchema', () => {
  it('requires a positive fee for a paid event', () => {
    expect(putPaymentConfigSchema.safeParse({ isPaid: true, feeAmount: 0 }).success).toBe(false);
    expect(putPaymentConfigSchema.safeParse({ isPaid: true, feeAmount: 500 }).success).toBe(true);
  });

  it('requires a zero fee for a free event', () => {
    expect(putPaymentConfigSchema.safeParse({ isPaid: false, feeAmount: 0 }).success).toBe(true);
    expect(putPaymentConfigSchema.safeParse({ isPaid: false, feeAmount: 100 }).success).toBe(false);
  });

  it('rejects a non-BDT currency', () => {
    expect(putPaymentConfigSchema.safeParse({ isPaid: true, feeAmount: 500, currency: 'USD' }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(putPaymentConfigSchema.safeParse({ isPaid: true, feeAmount: 500, confirmed: true }).success).toBe(false);
  });
});

describe('submitPaymentSchema', () => {
  const base = { method: 'BKASH', amount: 500, reference: '8N7A2BXYZ' };

  it('accepts a minimal submission', () => {
    expect(submitPaymentSchema.safeParse(base).success).toBe(true);
  });

  it('rejects a non-approved method', () => {
    expect(submitPaymentSchema.safeParse({ ...base, method: 'PAYPAL' }).success).toBe(false);
  });

  it('rejects a non-positive amount', () => {
    expect(submitPaymentSchema.safeParse({ ...base, amount: 0 }).success).toBe(false);
    expect(submitPaymentSchema.safeParse({ ...base, amount: -5 }).success).toBe(false);
  });

  it('rejects a too-short reference', () => {
    expect(submitPaymentSchema.safeParse({ ...base, reference: 'ab' }).success).toBe(false);
  });

  it('rejects a client-supplied status (no mass assignment)', () => {
    expect(submitPaymentSchema.safeParse({ ...base, status: 'VERIFIED' }).success).toBe(false);
  });

  it('rejects a non-uuid proofMediaId', () => {
    expect(submitPaymentSchema.safeParse({ ...base, proofMediaId: 'nope' }).success).toBe(false);
  });
});

describe('methodAccountSchema', () => {
  it('accepts a valid bKash receiver', () => {
    expect(methodAccountSchema.safeParse({ method: 'BKASH', receiverAccount: '01812345678' }).success).toBe(true);
  });

  it('rejects an unknown account type', () => {
    expect(
      methodAccountSchema.safeParse({ method: 'BKASH', receiverAccount: '01812345678', accountType: 'WALLET' }).success,
    ).toBe(false);
  });
});

describe('file upload validation', () => {
  it('accepts allowed image and pdf types', () => {
    expect(() => validateUpload({ mimetype: 'image/png', originalname: 'a.png', size: 1024 })).not.toThrow();
    expect(() => validateUpload({ mimetype: 'application/pdf', originalname: 'a.pdf', size: 1024 })).not.toThrow();
  });

  it('rejects an unsafe mime type', () => {
    expect(() => validateUpload({ mimetype: 'application/x-msdownload', originalname: 'evil.exe', size: 10 })).toThrow();
  });

  it('rejects a dangerous extension even with a spoofed mime type', () => {
    expect(() => validateUpload({ mimetype: 'image/png', originalname: 'payload.exe', size: 10 })).toThrow();
  });

  it('rejects an oversized file', () => {
    expect(() => validateUpload({ mimetype: 'image/png', originalname: 'a.png', size: MAX_UPLOAD_BYTES + 1 })).toThrow();
  });

  it('rejects an empty file', () => {
    expect(() => validateUpload({ mimetype: 'image/png', originalname: 'a.png', size: 0 })).toThrow();
  });

  it('reports all errors at once', () => {
    try {
      validateUpload({ mimetype: 'text/html', originalname: 'x.html', size: 0 });
      throw new Error('expected failure');
    } catch (err) {
      expect(err.validationErrors.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('allows exactly JPEG, PNG, WebP, PDF', () => {
    expect(ALLOWED_MIME_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
  });
});
