/**
 * Venue / room-allocation lifecycle.
 *
 * A Venue is a bookable physical room. A VenueAllocation is the request to book
 * it for an event, reviewed by a Super Admin. Only an APPROVED allocation means
 * the room is "booked" in the apps.
 *
 * Mirrors PRD §5.4a and docs/STATE-TRANSITIONS.md §6.
 */

export const VENUE_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE']);

export const VENUE_ALLOCATION_STATUSES = Object.freeze([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);

/**
 * Legal allocation transitions.
 *
 *   PENDING   → APPROVED | REJECTED | CANCELLED
 *   APPROVED  → CANCELLED
 *   REJECTED  → (terminal)
 *   CANCELLED → (terminal)
 */
export const ALLOCATION_TRANSITIONS = Object.freeze({
  approve: { from: ['PENDING'], to: 'APPROVED' },
  reject: { from: ['PENDING'], to: 'REJECTED' },
  cancel: { from: ['PENDING', 'APPROVED'], to: 'CANCELLED' },
});

/** Statuses that occupy the room (render as "booked", block overlapping requests). */
export const OCCUPYING_STATUSES = Object.freeze(['PENDING', 'APPROVED']);

export function canAllocationTransition(action, from) {
  const rule = ALLOCATION_TRANSITIONS[action];
  return Boolean(rule && rule.from.includes(from));
}

export function nextAllocationStatus(action) {
  return ALLOCATION_TRANSITIONS[action]?.to ?? null;
}
