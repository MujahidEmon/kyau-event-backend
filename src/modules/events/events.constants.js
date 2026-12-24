/**
 * Event lifecycle: the single source of truth for legal transitions.
 * Mirrors docs/STATE-TRANSITIONS.md §1.3.
 *
 * A transition not listed here is rejected with 409 invalid_transition.
 */
export const EVENT_STATUSES = Object.freeze([
  'DRAFT',
  // Legacy single-stage submission status (kept for existing rows/clients).
  'SUBMITTED',
  'PENDING_HOD_APPROVAL',
  'PENDING_SUPER_ADMIN_APPROVAL',
  'APPROVED',
  'REJECTED',
  'PUBLISHED',
  'CANCELLED',
  'COMPLETED',
  'ARCHIVED',
]);

/**
 * action → { from: string[], to: string }
 *
 * `submit` has no single fixed target: the service routes it by the creator's
 * authority (Super Admin → APPROVED, HOD → PENDING_SUPER_ADMIN_APPROVAL,
 * faculty → PENDING_HOD_APPROVAL). The value below is only the fallback.
 */
export const EVENT_TRANSITIONS = Object.freeze({
  submit: { from: ['DRAFT', 'REJECTED'], to: 'PENDING_HOD_APPROVAL' },
  hod_approve: { from: ['PENDING_HOD_APPROVAL'], to: 'PENDING_SUPER_ADMIN_APPROVAL' },
  hod_reject: { from: ['PENDING_HOD_APPROVAL'], to: 'REJECTED' },
  // Final approval publishes the event immediately; APPROVED remains for
  // legacy rows created before one-step approval.
  approve: { from: ['PENDING_SUPER_ADMIN_APPROVAL', 'SUBMITTED'], to: 'PUBLISHED' },
  reject: { from: ['PENDING_SUPER_ADMIN_APPROVAL', 'SUBMITTED'], to: 'REJECTED' },
  publish: { from: ['APPROVED'], to: 'PUBLISHED' },
  cancel: { from: ['DRAFT', 'SUBMITTED', 'PENDING_HOD_APPROVAL', 'PENDING_SUPER_ADMIN_APPROVAL', 'APPROVED', 'PUBLISHED'], to: 'CANCELLED' },
  complete: { from: ['PUBLISHED'], to: 'COMPLETED' },
  archive: { from: ['COMPLETED', 'CANCELLED'], to: 'ARCHIVED' },
});

/** Statuses in which the event's content may still be edited. */
export const EDITABLE_STATUSES = Object.freeze([
  'DRAFT',
  'REJECTED',
  'PENDING_HOD_APPROVAL',
  'PENDING_SUPER_ADMIN_APPROVAL',
  'APPROVED',
  'PUBLISHED',
]);

/** Approval actions where the actor must not be the event creator. */
export const APPROVAL_ACTIONS = Object.freeze(['hod_approve', 'hod_reject', 'approve', 'reject']);

/** Fields whose post-approval change re-opens approval. */
export const CRITICAL_EVENT_FIELDS = Object.freeze([
  'title',
  'categoryId',
  'venue',
  'venueId',
  'startAt',
  'endAt',
  'registrationOpenAt',
  'registrationCloseAt',
  'capacity',
  'audience',
  'visibility',
]);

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
