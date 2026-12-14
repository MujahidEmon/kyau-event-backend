/**
 * Attendance rules. Mirrors STATE-TRANSITIONS §5 and the recorded proposed
 * defaults for the still-open decisions:
 *   D-28  check-in window = event.startAt − 2h … event.endAt
 *   D-31  undo resets the ticket's used_at
 *   D-12  attendance is event-wide (no per-session attendance)
 *   D-26  manual check-in requires an operational assignment (SCANNER/ORGANIZER)
 */

export const CHECKIN_WINDOW_BEFORE_MS = 2 * 60 * 60 * 1000; // 2 hours before start

export const ATTENDANCE_METHODS = Object.freeze(['QR', 'MANUAL']);

/**
 * Scanner outcomes. Success returns `result: 'VALID'`; failures keep the
 * existing stable error codes:
 *   ALREADY_CHECKED_IN → 409 ticket_already_used
 *   INVALID            → 404 ticket_invalid
 *   WRONG_EVENT        → 404 ticket_invalid (deliberately non-disclosing)
 *   CANCELLED          → 409 registration_not_confirmed
 *   NOT_ELIGIBLE       → 409 registration_not_confirmed
 */
export const CHECKIN_RESULTS = Object.freeze([
  'VALID',
  'ALREADY_CHECKED_IN',
  'INVALID',
  'CANCELLED',
  'NOT_ELIGIBLE',
  'WRONG_EVENT',
]);

export const CORRECTION_TYPES = Object.freeze(['UNDO', 'REINSTATE', 'EDIT']);

/**
 * Is the event currently inside the check-in window?
 * Window: [startAt - 2h, endAt].
 */
export function isWithinCheckinWindow(event, now = new Date()) {
  const t = now.getTime();
  const start = new Date(event.startAt).getTime();
  const end = new Date(event.endAt).getTime();
  return t >= start - CHECKIN_WINDOW_BEFORE_MS && t <= end;
}

/** Statuses in which an event accepts check-in at all. */
export const CHECKIN_EVENT_STATUSES = Object.freeze(['PUBLISHED', 'COMPLETED']);

/**
 * Default assignment types that carry the `attendance:manual_checkin` key
 * (D-26). The authoritative check is the permission key itself, so a custom
 * role can also hold it. Committee/volunteer membership alone does not.
 */
export const MANUAL_CHECKIN_ASSIGNMENTS = Object.freeze(['SCANNER', 'ORGANIZER']);
