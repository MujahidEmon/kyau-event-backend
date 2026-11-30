/**
 * Event lifecycle: the single source of truth for legal transitions.
 * Mirrors docs/STATE-TRANSITIONS.md §1.3.
 *
 * A transition not listed here is rejected with 409 invalid_transition.
 */
export const EVENT_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'PUBLISHED',
  'CANCELLED',
  'COMPLETED',
  'ARCHIVED',
]);

/** action → { from: string[], to: string } */
export const EVENT_TRANSITIONS = Object.freeze({
  submit: { from: ['DRAFT', 'REJECTED'], to: 'SUBMITTED' },
  approve: { from: ['SUBMITTED'], to: 'APPROVED' },
  reject: { from: ['SUBMITTED'], to: 'REJECTED' },
  publish: { from: ['APPROVED'], to: 'PUBLISHED' },
  cancel: { from: ['DRAFT', 'SUBMITTED', 'PUBLISHED'], to: 'CANCELLED' },
  complete: { from: ['PUBLISHED'], to: 'COMPLETED' },
  archive: { from: ['COMPLETED', 'CANCELLED'], to: 'ARCHIVED' },
});

/** Statuses in which the event's content may still be edited. */
export const EDITABLE_STATUSES = Object.freeze(['DRAFT', 'REJECTED', 'APPROVED', 'PUBLISHED']);

/** Statuses after which no further mutation is allowed (read-only). */
export const TERMINAL_STATUSES = Object.freeze(['ARCHIVED']);

export function canTransition(action, fromStatus) {
  const rule = EVENT_TRANSITIONS[action];
  return Boolean(rule && rule.from.includes(fromStatus));
}

export function nextStatus(action) {
  return EVENT_TRANSITIONS[action]?.to ?? null;
}

/**
 * Derived (not persisted) temporal state, computed from timestamps + status.
 */
export function deriveEventState(event, now = new Date()) {
  if (!event) return null;
  if (event.status !== 'PUBLISHED') return null;

  const t = now.getTime();
  const start = new Date(event.startAt).getTime();
  const end = new Date(event.endAt).getTime();
  const open = new Date(event.registrationOpenAt).getTime();
  const close = new Date(event.registrationCloseAt).getTime();

  const state = {};
  state.registrationOpen = t >= open && t <= close;
  state.ongoing = t >= start && t <= end;
  return state;
}
