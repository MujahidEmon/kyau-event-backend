import { describe, it, expect, vi, beforeEach } from 'vitest';

// Stub the Prisma client module used by the access-control service.
const findUnique = vi.fn();
vi.mock('../src/config/prisma.js', () => ({
  getPrisma: () => ({ user: { findUnique } }),
}));

const { resolvePrincipal, can, flattenPermissions, departmentIdsFor, eventIdsFor } =
  await import('../src/modules/access-control/access-control.service.js');
const { PERMISSION_KEYS, ROLE_DEFINITIONS, ASSIGNMENT_GRANTS } = await import(
  '../src/modules/access-control/permissions.constants.js'
);

function userRow(overrides = {}) {
  return {
    id: 'u1',
    departmentId: 'd1',
    userRoles: [],
    assignments: [],
    committeeMemberships: [],
    ...overrides,
  };
}

beforeEach(() => {
  findUnique.mockReset();
});

describe('catalog integrity', () => {
  it('every role grant references a known permission key', () => {
    const known = new Set(PERMISSION_KEYS);
    for (const [role, def] of Object.entries(ROLE_DEFINITIONS)) {
      for (const key of def.permissions) {
        if (key === '*') continue;
        expect(known.has(key), `${role} -> ${key} is not in the catalog`).toBe(true);
      }
    }
  });

  it('every assignment/committee grant references a known key', () => {
    const known = new Set(PERMISSION_KEYS);
    for (const [type, keys] of Object.entries(ASSIGNMENT_GRANTS)) {
      for (const key of keys) expect(known.has(key), `${type} -> ${key}`).toBe(true);
    }
  });

  it('has no duplicate permission keys', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
  });
});

describe('resolvePrincipal - ADMIN', () => {
  it('grants registration permissions only through an explicit event assignment', async () => {
    findUnique.mockResolvedValue(
      userRow({
        userRoles: [{ role: { name: 'ADMIN' }, departmentId: null }],
        assignments: [
          { eventId: 'e1', assignmentType: 'EVENT_ORGANIZER', permissionsOverride: null },
        ],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'event:update', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'event:assign_staff', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'registration:approve', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'registration:read_assigned', { eventId: 'e1' })).toBe(true);
    // Event-scoped only: another event gets nothing.
    expect(can(p, 'registration:read_assigned', { eventId: 'e2' })).toBe(false);
    expect(p.isAdmin).toBe(true);
  });
});

describe('resolvePrincipal - SUPER_ADMIN', () => {
  it('is super admin and bypasses all checks', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'SUPER_ADMIN' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    expect(p.isSuperAdmin).toBe(true);
    expect(can(p, 'anything:at_all', { departmentId: 'other', eventId: 'evt' })).toBe(true);
  });
});

describe('resolvePrincipal - DEPARTMENT scope', () => {
  it('grants department permissions only within the bound department', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'DEPT_ADMIN' }, departmentId: 'd1' }] }));
    const p = await resolvePrincipal('u1');

    expect(can(p, 'registration:approve', { departmentId: 'd1' })).toBe(true);
    // Another department → denied.
    expect(can(p, 'registration:approve', { departmentId: 'd2' })).toBe(false);
    // No department context → denied (deny by default).
    expect(can(p, 'registration:approve', {})).toBe(false);
  });

  it('does NOT grant event approval (open decision D-5, deny by default)', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'DEPT_ADMIN' }, departmentId: 'd1' }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, 'event:approve', { departmentId: 'd1' })).toBe(false);
  });

  it('does NOT grant payment verification/read/proof (open decision D-F)', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'DEPT_ADMIN' }, departmentId: 'd1' }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, 'payment:verify', { eventId: 'e1', departmentId: 'd1' })).toBe(false);
    expect(can(p, 'payment:read_proof', { eventId: 'e1' })).toBe(false);
  });

  it('does NOT grant user:assign_role (open decision D-H)', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'DEPT_ADMIN' }, departmentId: 'd1' }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, 'user:assign_role', { departmentId: 'd1' })).toBe(false);
  });
});

describe('resolvePrincipal - EVENT assignment scope', () => {
  it('organizer assignment grants rights on THAT event only', async () => {
    findUnique.mockResolvedValue(
      userRow({
        userRoles: [{ role: { name: 'ORGANIZER' }, departmentId: 'd1' }],
        assignments: [{ eventId: 'e1', assignmentType: 'ORGANIZER', permissionsOverride: null }],
      }),
    );
    const p = await resolvePrincipal('u1');

    expect(can(p, 'registration:approve', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'event:read_assigned', { eventId: 'e1' })).toBe(true);
    // Different event → denied. An organizer does not access all events.
    expect(can(p, 'registration:approve', { eventId: 'e2' })).toBe(false);
  });

  it('organizer assignment does NOT grant payment verification', async () => {
    findUnique.mockResolvedValue(
      userRow({
        assignments: [{ eventId: 'e1', assignmentType: 'ORGANIZER', permissionsOverride: null }],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'payment:verify', { eventId: 'e1' })).toBe(false);
  });

  it('PAYMENT_VERIFIER assignment grants verification on that event only', async () => {
    findUnique.mockResolvedValue(
      userRow({
        assignments: [{ eventId: 'e1', assignmentType: 'PAYMENT_VERIFIER', permissionsOverride: null }],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'payment:verify', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'payment:read_proof', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'payment:verify', { eventId: 'e2' })).toBe(false);
  });

  it('SCANNER assignment grants check-in on that event only', async () => {
    findUnique.mockResolvedValue(
      userRow({ assignments: [{ eventId: 'e1', assignmentType: 'SCANNER', permissionsOverride: null }] }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'attendance:checkin', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'attendance:checkin', { eventId: 'e2' })).toBe(false);
  });

  it('honours permissionsOverride on an assignment', async () => {
    findUnique.mockResolvedValue(
      userRow({
        assignments: [
          { eventId: 'e1', assignmentType: 'VOLUNTEER', permissionsOverride: ['attendance:read_assigned'] },
        ],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'attendance:read_assigned', { eventId: 'e1' })).toBe(true);
  });
});

describe('resolvePrincipal - committee scope', () => {
  it('committee lead can manage tasks on that event only (least privilege)', async () => {
    findUnique.mockResolvedValue(
      userRow({
        committeeMemberships: [{ roleInCommittee: 'LEAD', committee: { eventId: 'e1' } }],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'committee:manage_tasks', { eventId: 'e1' })).toBe(true);
    // Committee membership never grants event administration.
    expect(can(p, 'event:update', { eventId: 'e1' })).toBe(false);
    expect(can(p, 'registration:approve', { eventId: 'e1' })).toBe(false);
    expect(can(p, 'committee:manage_tasks', { eventId: 'e2' })).toBe(false);
  });

  it('plain committee member can only update own tasks', async () => {
    findUnique.mockResolvedValue(
      userRow({ committeeMemberships: [{ roleInCommittee: 'MEMBER', committee: { eventId: 'e1' } }] }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'committee:update_own_task', { eventId: 'e1' })).toBe(true);
    expect(can(p, 'committee:manage_tasks', { eventId: 'e1' })).toBe(false);
  });
});

describe('resolvePrincipal - SELF scope', () => {
  it('student gets self-service keys but no admin keys', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'STUDENT' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, 'registration:create_self')).toBe(true);
    expect(can(p, 'registration:read_self')).toBe(true);
    expect(can(p, 'registration:approve', { eventId: 'e1' })).toBe(false);
    expect(can(p, 'user:read_dept', { departmentId: 'd1' })).toBe(false);
  });

  it('faculty can participate in eligible events and still manage their department', async () => {
    findUnique.mockResolvedValue(
      userRow({ userRoles: [{ role: { name: 'FACULTY' }, departmentId: 'd1' }] }),
    );
    const p = await resolvePrincipal('u1');
    expect(can(p, 'registration:create_self')).toBe(true);
    expect(can(p, 'payment:submit_self')).toBe(true);
    expect(can(p, 'event:read_public')).toBe(true);
    expect(can(p, 'event:create', { departmentId: 'd1' })).toBe(true);
    expect(can(p, 'registration:approve', { departmentId: 'd1' })).toBe(true);
  });

  it('student gets public event sub-resource read without staff grants', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'STUDENT' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, 'event:read_public')).toBe(true);
    expect(can(p, 'event:update', { eventId: 'e1' })).toBe(false);
  });
});

describe('deny-by-default', () => {
  it('denies when the user has no roles or assignments', async () => {
    findUnique.mockResolvedValue(userRow());
    const p = await resolvePrincipal('u1');
    expect(can(p, 'event:read_any')).toBe(false);
    expect(can(p, 'registration:approve', { eventId: 'e1', departmentId: 'd1' })).toBe(false);
  });

  it('denies for a null principal', () => {
    expect(can(null, 'event:read_any')).toBe(false);
  });

  it('throws when the user does not exist', async () => {
    findUnique.mockResolvedValue(null);
    await expect(resolvePrincipal('missing')).rejects.toThrow();
  });
});

describe('mode any/all', () => {
  it('any mode passes with a single matching key', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'STUDENT' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, ['user:read_self', 'payment:verify'], { mode: 'any' })).toBe(true);
  });

  it('all mode requires every key', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'STUDENT' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    expect(can(p, ['user:read_self', 'payment:verify'], { mode: 'all' })).toBe(false);
  });
});

describe('scope helpers', () => {
  it('departmentIdsFor lists only in-scope departments for a key', async () => {
    findUnique.mockResolvedValue(
      userRow({
        userRoles: [
          { role: { name: 'DEPT_ADMIN' }, departmentId: 'd1' },
          { role: { name: 'DEPT_ADMIN' }, departmentId: 'd2' },
        ],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(departmentIdsFor(p, 'registration:approve').sort()).toEqual(['d1', 'd2']);
    expect(departmentIdsFor(p, 'event:approve')).toEqual([]);
    expect(departmentIdsFor({ isSuperAdmin: true }, 'anything')).toBeNull();
  });

  it('eventIdsFor lists only assigned events', async () => {
    findUnique.mockResolvedValue(
      userRow({
        assignments: [
          { eventId: 'e1', assignmentType: 'SCANNER', permissionsOverride: null },
          { eventId: 'e2', assignmentType: 'PAYMENT_VERIFIER', permissionsOverride: null },
        ],
      }),
    );
    const p = await resolvePrincipal('u1');
    expect(eventIdsFor(p, 'attendance:checkin')).toEqual(['e1']);
    expect(eventIdsFor(p, 'payment:verify')).toEqual(['e2']);
  });

  it('flattenPermissions returns a sorted unique list without passwords/etc', async () => {
    findUnique.mockResolvedValue(userRow({ userRoles: [{ role: { name: 'STUDENT' }, departmentId: null }] }));
    const p = await resolvePrincipal('u1');
    const flat = flattenPermissions(p);
    expect(flat).toEqual([...new Set(flat)].sort());
    expect(flat).toContain('registration:read_self');
  });
});
