import { describe, it, expect } from 'vitest';
import {
  isWithinCheckinWindow,
  CHECKIN_WINDOW_BEFORE_MS,
  MANUAL_CHECKIN_ASSIGNMENTS,
  CHECKIN_EVENT_STATUSES,
  CORRECTION_TYPES,
} from '../src/modules/attendance/attendance.constants.js';
import { qrCheckinSchema, manualCheckinSchema, correctionSchema } from '../src/modules/attendance/attendance.validation.js';

describe('check-in window (D-28: start − 2h … end)', () => {
  const event = {
    startAt: '2026-06-01T10:00:00Z',
    endAt: '2026-06-01T16:00:00Z',
  };

  it('allows check-in two hours before start', () => {
    const t = new Date(Date.parse(event.startAt) - CHECKIN_WINDOW_BEFORE_MS);
    expect(isWithinCheckinWindow(event, t)).toBe(true);
  });

  it('rejects check-in more than two hours before start', () => {
    const t = new Date(Date.parse(event.startAt) - CHECKIN_WINDOW_BEFORE_MS - 60_000);
    expect(isWithinCheckinWindow(event, t)).toBe(false);
  });

  it('allows check-in during the event', () => {
    expect(isWithinCheckinWindow(event, new Date('2026-06-01T12:00:00Z'))).toBe(true);
  });

  it('allows check-in exactly at the end', () => {
    expect(isWithinCheckinWindow(event, new Date('2026-06-01T16:00:00Z'))).toBe(true);
  });

  it('rejects check-in after the end', () => {
    expect(isWithinCheckinWindow(event, new Date('2026-06-01T16:00:01Z'))).toBe(false);
  });

  it('rejects far in the past', () => {
    expect(isWithinCheckinWindow(event, new Date('2026-05-01T00:00:00Z'))).toBe(false);
  });
});

describe('staff rules', () => {
  it('manual check-in requires SCANNER or ORGANIZER (D-26)', () => {
    expect(MANUAL_CHECKIN_ASSIGNMENTS).toEqual(['SCANNER', 'ORGANIZER']);
    // Volunteer / committee membership intentionally excluded.
    expect(MANUAL_CHECKIN_ASSIGNMENTS).not.toContain('VOLUNTEER');
    expect(MANUAL_CHECKIN_ASSIGNMENTS).not.toContain('COMMITTEE_MEMBER');
  });

  it('check-in is available only for published or completed events', () => {
    expect(CHECKIN_EVENT_STATUSES).toEqual(['PUBLISHED', 'COMPLETED']);
    for (const bad of ['DRAFT', 'SUBMITTED', 'APPROVED', 'CANCELLED', 'ARCHIVED', 'REJECTED']) {
      expect(CHECKIN_EVENT_STATUSES).not.toContain(bad);
    }
  });

  it('correction types are the three approved ones', () => {
    expect(CORRECTION_TYPES).toEqual(['UNDO', 'REINSTATE', 'EDIT']);
  });
});

describe('attendance payload validation', () => {
  it('QR requires a token', () => {
    expect(qrCheckinSchema.safeParse({}).success).toBe(false);
    expect(qrCheckinSchema.safeParse({ token: 'short' }).success).toBe(false);
    expect(qrCheckinSchema.safeParse({ token: 'x'.repeat(43) }).success).toBe(true);
  });

  it('QR rejects a client-supplied eventId or staff id', () => {
    expect(
      qrCheckinSchema.safeParse({ token: 'x'.repeat(43), eventId: '11111111-1111-4111-8111-111111111111' }).success,
    ).toBe(false);
  });

  it('manual check-in requires a registrationId and a reason', () => {
    expect(manualCheckinSchema.safeParse({ registrationId: '11111111-1111-4111-8111-111111111111' }).success).toBe(false);
    expect(
      manualCheckinSchema.safeParse({
        registrationId: '11111111-1111-4111-8111-111111111111',
        reason: 'phone battery dead',
      }).success,
    ).toBe(true);
  });

  it('correction requires a valid type and reason', () => {
    expect(correctionSchema.safeParse({ correctionType: 'DELETE', reason: 'mistake' }).success).toBe(false);
    expect(correctionSchema.safeParse({ correctionType: 'UNDO', reason: 'x' }).success).toBe(false);
    expect(correctionSchema.safeParse({ correctionType: 'UNDO', reason: 'scanned wrong person' }).success).toBe(true);
  });
});
