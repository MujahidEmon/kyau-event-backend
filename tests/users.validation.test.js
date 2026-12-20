import { describe, it, expect } from 'vitest';
import {
  updateMeSchema,
  updateUserSchema,
  createUserSchema,
  listUsersQuerySchema,
  assignRoleSchema,
} from '../src/modules/users/users.validation.js';
import {
  createDepartmentSchema,
  updateDepartmentSchema,
  listDepartmentsQuerySchema,
} from '../src/modules/departments/departments.validation.js';

describe('protected-field rejection (mass assignment)', () => {
  const protectedFields = {
    passwordHash: 'x',
    password: 'x',
    tokenVersion: 9,
    status: 'ACTIVE',
    roles: [],
  };

  for (const [field, value] of Object.entries(protectedFields)) {
    it(`rejects "${field}" on updateMe`, () => {
      const res = updateMeSchema.safeParse({ fullName: 'New Name', [field]: value });
      expect(res.success).toBe(false);
    });

    it(`rejects "${field}" on updateUser`, () => {
      const res = updateUserSchema.safeParse({ fullName: 'New Name', [field]: value });
      expect(res.success).toBe(false);
    });
  }

  it('rejects unknown fields (strict schema)', () => {
    expect(updateMeSchema.safeParse({ fullName: 'Ok Name', isSuperAdmin: true }).success).toBe(false);
  });

  it('rejects an empty update', () => {
    expect(updateMeSchema.safeParse({}).success).toBe(false);
  });

  it('accepts an allow-listed profile update', () => {
    const res = updateMeSchema.safeParse({ fullName: 'Ali Rahman', phone: '+8801700000000' });
    expect(res.success).toBe(true);
  });

  it('accepts email and a clearable phone', () => {
    const res = updateMeSchema.safeParse({ email: 'ali@kyau.edu.bd', phone: null });
    expect(res.success).toBe(true);
    expect(res.data.phone).toBeNull();
    expect(updateMeSchema.safeParse({ phone: '' }).data.phone).toBeNull();
    expect(updateMeSchema.safeParse({ email: 'not-an-email' }).success).toBe(false);
  });
});

describe('createUserSchema', () => {
  it('requires a login identifier (email or studentId)', () => {
    expect(createUserSchema.safeParse({ fullName: 'No Id' }).success).toBe(false);
  });

  it('accepts email only', () => {
    expect(createUserSchema.safeParse({ fullName: 'A B', email: 'a@b.com' }).success).toBe(true);
  });

  it('accepts studentId only', () => {
    expect(createUserSchema.safeParse({ fullName: 'A B', studentId: 'S12345' }).success).toBe(true);
  });

  it('rejects client-supplied passwordHash', () => {
    expect(
      createUserSchema.safeParse({ fullName: 'A B', email: 'a@b.com', passwordHash: 'x' }).success,
    ).toBe(false);
  });
});

describe('department validation', () => {
  it('uppercases and validates the code', () => {
    const res = createDepartmentSchema.safeParse({ name: 'Computer Science', code: 'cse' });
    expect(res.success).toBe(true);
    expect(res.data.code).toBe('CSE');
  });

  it('rejects an invalid code', () => {
    expect(createDepartmentSchema.safeParse({ name: 'Bad', code: 'a b!' }).success).toBe(false);
  });

  it('rejects an empty update', () => {
    expect(updateDepartmentSchema.safeParse({}).success).toBe(false);
  });
});

describe('list query validation', () => {
  it('coerces pagination and keeps filters', () => {
    const res = listUsersQuerySchema.safeParse({ page: '2', limit: '10', status: 'ACTIVE', role: 'STUDENT' });
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({ page: 2, limit: 10, status: 'ACTIVE', role: 'STUDENT' });
  });

  it('rejects a bad status filter', () => {
    expect(listUsersQuerySchema.safeParse({ status: 'DELETED' }).success).toBe(false);
  });

  it('caps the limit', () => {
    expect(listDepartmentsQuerySchema.safeParse({ limit: '9999' }).success).toBe(false);
  });
});

describe('assignRoleSchema', () => {
  it('requires a uuid roleId', () => {
    expect(assignRoleSchema.safeParse({ roleId: 'not-a-uuid' }).success).toBe(false);
    expect(assignRoleSchema.safeParse({ roleId: '11111111-1111-4111-8111-111111111111' }).success).toBe(true);
  });
});
