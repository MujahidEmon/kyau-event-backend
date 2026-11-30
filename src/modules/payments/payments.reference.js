/**
 * Payment reference normalization and duplicate detection strategy.
 *
 * MFS transaction IDs are heterogeneous across providers, so normalization is
 * conservative: trim, uppercase, and strip whitespace and common separators.
 * This is the "provider-aware" strategy from PROJECT_CONTEXT §5.6, kept
 * deliberately simple and reversible.
 *
 * OPEN DECISION D-A: the *scope* of duplicate detection is unresolved
 * (global per (method, ref) / per event / per participant). Until it is decided,
 * this module performs a non-unique lookup within the same event and flags a
 * duplicate — it does NOT create a global unique constraint. See payments
 * service `assertReferenceNotDuplicate`.
 */

export function normalizeReference(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

export function isValidReference(normalized) {
  // At least 4 alphanumeric characters after normalization.
  return /^[A-Z0-9]{4,64}$/.test(normalized);
}

/** Approved manual payment methods (bank only when explicitly enabled per event). */
export const PAYMENT_METHODS = Object.freeze(['BKASH', 'NAGAD', 'ROCKET', 'OTHER_MFS', 'BANK']);

export const METHOD_LABELS = Object.freeze({
  BKASH: 'bKash',
  NAGAD: 'Nagad',
  ROCKET: 'Rocket',
  OTHER_MFS: 'Other MFS',
  BANK: 'Bank transfer',
});
