import { describe, it, expect, beforeAll } from 'vitest';
import { hashPassword, verifyPassword } from '../src/utils/password.js';
import { generateOpaqueToken, hashToken, safeEqual } from '../src/utils/crypto.js';
import { loginSchema, refreshSchema, changePasswordSchema } from '../src/modules/auth/auth.validation.js';

beforeAll(() => {
  process.env.JWT_ACCESS_SECRET ||= 'unit-test-access-secret-0123456789';
});

describe('password hashing', () => {
  it('never returns the plaintext and verifies correctly', async () => {
    const hash = await hashPassword('S3cret-pass', 10);
    expect(hash).not.toBe('S3cret-pass');
    expect(hash.startsWith('$2')).toBe(true);
    expect(await verifyPassword('S3cret-pass', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('S3cret-pass', 10);
    expect(await verifyPassword('wrong-pass', hash)).toBe(false);
  });

  it('returns false for a missing hash', async () => {
    expect(await verifyPassword('x', undefined)).toBe(false);
  });
});

describe('crypto helpers', () => {
  it('generates unique opaque tokens', () => {
    const a = generateOpaqueToken(48);
    const b = generateOpaqueToken(48);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(40);
  });

  it('hashes deterministically and hides the raw token', () => {
    const token = generateOpaqueToken();
    const hash = hashToken(token);
    expect(hash).not.toBe(token);
    expect(hash).toHaveLength(64);
    expect(hashToken(token)).toBe(hash);
  });

  it('constant-time equality works', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('loginSchema', () => {
  it('accepts email + password', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'longenough' }).success).toBe(true);
  });

  it('accepts studentId + password', () => {
    expect(loginSchema.safeParse({ studentId: 'S123', password: 'longenough' }).success).toBe(true);
  });

  it('rejects both identifiers', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', studentId: 'S1', password: 'longenough' }).success).toBe(false);
  });

  it('rejects neither identifier', () => {
    expect(loginSchema.safeParse({ password: 'longenough' }).success).toBe(false);
  });

  it('rejects a short password', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'short' }).success).toBe(false);
  });
});

describe('refreshSchema', () => {
  it('requires a reasonably sized token', () => {
    expect(refreshSchema.safeParse({ refreshToken: 'short' }).success).toBe(false);
    expect(refreshSchema.safeParse({ refreshToken: 'x'.repeat(40) }).success).toBe(true);
  });
});

describe('changePasswordSchema', () => {
  it('rejects identical old/new passwords', () => {
    expect(
      changePasswordSchema.safeParse({ currentPassword: 'samepass1', newPassword: 'samepass1' }).success,
    ).toBe(false);
  });

  it('accepts distinct passwords', () => {
    expect(
      changePasswordSchema.safeParse({ currentPassword: 'oldpass12', newPassword: 'newpass12' }).success,
    ).toBe(true);
  });
});
