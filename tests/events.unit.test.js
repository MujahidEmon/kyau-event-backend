import { describe, it, expect } from 'vitest';
import {
  canTransition,
  nextStatus,
  deriveEventState,
  EVENT_TRANSITIONS,
  EVENT_STATUSES,
} from '../src/modules/events/events.constants.js';
import {
  createEventSchema,
  updateEventSchema,
  rejectEventSchema,
  cancelEventSchema,
  registrationWindowSchema,
} from '../src/modules/events/events.validation.js';
import { createCategorySchema, APPROVED_SLUGS } from '../src/modules/event-categories/event-categories.service.js';

describe('event transition table (STATE-TRANSITIONS §1.3)', () => {
  const legal = [
    ['submit', 'DRAFT', 'PENDING_HOD_APPROVAL'],
    ['submit', 'REJECTED', 'PENDING_HOD_APPROVAL'],
    ['hod_approve', 'PENDING_HOD_APPROVAL', 'PENDING_SUPER_ADMIN_APPROVAL'],
    ['hod_reject', 'PENDING_HOD_APPROVAL', 'REJECTED'],
    // Final approval publishes directly.
    ['approve', 'PENDING_SUPER_ADMIN_APPROVAL', 'PUBLISHED'],
    // Legacy single-stage rows remain approvable.
    ['approve', 'SUBMITTED', 'PUBLISHED'],
    ['reject', 'SUBMITTED', 'REJECTED'],
    ['publish', 'APPROVED', 'PUBLISHED'],
    ['cancel', 'DRAFT', 'CANCELLED'],
    ['cancel', 'PENDING_HOD_APPROVAL', 'CANCELLED'],
    ['cancel', 'SUBMITTED', 'CANCELLED'],
    ['cancel', 'PUBLISHED', 'CANCELLED'],
    ['complete', 'PUBLISHED', 'COMPLETED'],
    ['archive', 'COMPLETED', 'ARCHIVED'],
    ['archive', 'CANCELLED', 'ARCHIVED'],
  ];

  for (const [action, from, to] of legal) {
    it(`allows ${action}: ${from} → ${to}`, () => {
      expect(canTransition(action, from)).toBe(true);
      expect(nextStatus(action)).toBe(to);
    });
  }

  const illegal = [
    ['publish', 'DRAFT'],
    ['publish', 'SUBMITTED'],
    ['publish', 'REJECTED'],
    ['publish', 'PUBLISHED'],
    ['submit', 'PUBLISHED'],
    ['approve', 'DRAFT'],
    // Super-Admin final approval cannot skip the HOD stage.
    ['approve', 'PENDING_HOD_APPROVAL'],
    ['hod_approve', 'SUBMITTED'],
    ['hod_approve', 'PENDING_SUPER_ADMIN_APPROVAL'],
    ['complete', 'APPROVED'],
    ['archive', 'PUBLISHED'],
    ['cancel', 'COMPLETED'],
    ['cancel', 'ARCHIVED'],
    ['anything', 'DRAFT'],
  ];

  for (const [action, from] of illegal) {
    it(`rejects ${action}: ${from} → ?`, () => {
      expect(canTransition(action, from)).toBe(false);
    });
  }

  it('never transitions out of ARCHIVED', () => {
    for (const action of Object.keys(EVENT_TRANSITIONS)) {
      expect(canTransition(action, 'ARCHIVED')).toBe(false);
    }
  });

  it('exposes the persisted statuses including the two-stage approval states', () => {
    expect(EVENT_STATUSES).toEqual([
      'DRAFT',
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
  });
});

describe('deriveEventState', () => {
  const now = new Date('2026-05-01T10:00:00Z');
  const base = {
    status: 'PUBLISHED',
    startAt: '2026-05-10T09:00:00Z',
    endAt: '2026-05-10T17:00:00Z',
    registrationOpenAt: '2026-04-20T00:00:00Z',
    registrationCloseAt: '2026-05-08T23:59:59Z',
  };

  it('reports registration open before close', () => {
    expect(deriveEventState(base, now)).toMatchObject({ registrationOpen: true, ongoing: false });
  });

  it('reports ongoing during the event', () => {
    const during = new Date('2026-05-10T12:00:00Z');
    expect(deriveEventState(base, during)).toMatchObject({ registrationOpen: false, ongoing: true });
  });

  it('returns null for non-published events', () => {
    expect(deriveEventState({ ...base, status: 'DRAFT' }, now)).toBeNull();
  });
});

const validEvent = {
  title: 'AI Research Seminar',
  description: 'A seminar about AI',
  categoryId: '11111111-1111-4111-8111-111111111111',
  departmentId: '22222222-2222-4222-8222-222222222222',
  startAt: '2026-12-10T09:00:00Z',
  endAt: '2026-12-10T13:00:00Z',
  registrationOpenAt: '2026-11-25T00:00:00Z',
  registrationCloseAt: '2026-12-08T23:59:59Z',
  capacity: 200,
  requiresApproval: true,
};

describe('createEventSchema date rules', () => {
  it('accepts a valid window', () => {
    expect(createEventSchema.safeParse(validEvent).success).toBe(true);
  });

  it('rejects endAt <= startAt', () => {
    const res = createEventSchema.safeParse({ ...validEvent, endAt: '2026-12-10T08:00:00Z' });
    expect(res.success).toBe(false);
  });

  it('rejects registrationCloseAt after startAt', () => {
    const res = createEventSchema.safeParse({ ...validEvent, registrationCloseAt: '2026-12-11T00:00:00Z' });
    expect(res.success).toBe(false);
  });

  it('rejects registrationOpenAt >= registrationCloseAt', () => {
    const res = createEventSchema.safeParse({
      ...validEvent,
      registrationOpenAt: '2026-12-09T00:00:00Z',
    });
    expect(res.success).toBe(false);
  });

  it('rejects a non-ISO timestamp', () => {
    expect(createEventSchema.safeParse({ ...validEvent, startAt: '10 Dec 2026' }).success).toBe(false);
  });

  it('rejects negative capacity', () => {
    expect(createEventSchema.safeParse({ ...validEvent, capacity: -1 }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(createEventSchema.safeParse({ ...validEvent, status: 'PUBLISHED' }).success).toBe(false);
  });
});

describe('updateEventSchema', () => {
  it('accepts a partial update', () => {
    expect(updateEventSchema.safeParse({ title: 'New Title' }).success).toBe(true);
  });

  it('rejects an empty update', () => {
    expect(updateEventSchema.safeParse({}).success).toBe(false);
  });

  it('still enforces window rules when dates are provided', () => {
    const res = updateEventSchema.safeParse({
      startAt: '2026-12-10T09:00:00Z',
      endAt: '2026-12-10T08:00:00Z',
    });
    expect(res.success).toBe(false);
  });
});

describe('action payloads', () => {
  it('reject/cancel require a reason of at least 5 chars', () => {
    expect(rejectEventSchema.safeParse({ reason: 'no' }).success).toBe(false);
    expect(rejectEventSchema.safeParse({ reason: 'incomplete data' }).success).toBe(true);
    expect(cancelEventSchema.safeParse({}).success).toBe(false);
  });

  it('registration window requires close and keeps open < close', () => {
    expect(registrationWindowSchema.safeParse({ registrationCloseAt: '2026-12-01T00:00:00Z' }).success).toBe(true);
    const bad = registrationWindowSchema.safeParse({
      registrationOpenAt: '2026-12-05T00:00:00Z',
      registrationCloseAt: '2026-12-01T00:00:00Z',
    });
    expect(bad.success).toBe(false);
  });
});

describe('category allow-list', () => {
  it('accepts exactly the six approved categories', () => {
    expect(APPROVED_SLUGS).toEqual([
      'seminar', 'workshop', 'conference', 'training-session', 'department-tour', 'cultural-program',
    ]);
    for (const name of ['Seminar', 'Workshop', 'Conference', 'Training Session', 'Department Tour', 'Cultural Program']) {
      expect(createCategorySchema.safeParse({ name }).success).toBe(true);
    }
  });

  it('rejects explicitly excluded categories', () => {
    for (const name of ['Hackathon', 'Sports Event', 'Career Fair', 'Orientation Program', 'Farewell Program']) {
      expect(createCategorySchema.safeParse({ name }).success).toBe(false);
    }
  });
});
