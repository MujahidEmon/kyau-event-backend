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
 * Assignment types allowed to perform manual check-in (D-26).
 * Plain committee membership / volunteer status is NOT enough.
 */
export const MANUAL_CHECKIN_ASSIGNMENTS = Object.freeze(['SCANNER', 'ORGANIZER']);
