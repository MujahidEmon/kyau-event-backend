import { describe, it, expect } from 'vitest';
import { permissionMatches, hasPermission, hasAnyPermission } from '../src/utils/permissions.js';

describe('permissionMatches', () => {
  it('matches exact keys', () => {
    expect(permissionMatches('event:publish', 'event:publish')).toBe(true);
    expect(permissionMatches('event:publish', 'event:approve')).toBe(false);
  });

  it('supports wildcards', () => {
    expect(permissionMatches('*', 'payment:verify')).toBe(true);
    expect(permissionMatches('event:*', 'event:publish')).toBe(true);
    expect(permissionMatches('event:*', 'payment:verify')).toBe(false);
  });

  it('is false for non-strings', () => {
    expect(permissionMatches(undefined, 'a:b')).toBe(false);
  });
});

describe('hasPermission (all)', () => {
  it('requires every key', () => {
    expect(hasPermission(['event:read', 'event:publish'], ['event:read', 'event:publish'])).toBe(true);
    expect(hasPermission(['event:read'], ['event:read', 'event:publish'])).toBe(false);
  });

  it('accepts a single required key', () => {
    expect(hasPermission(['event:read'], 'event:read')).toBe(true);
  });

  it('handles non-array grants', () => {
    expect(hasPermission(undefined, 'event:read')).toBe(false);
  });
});

describe('hasAnyPermission (any)', () => {
  it('is satisfied by one of the keys', () => {
    expect(hasAnyPermission(['event:read'], ['event:read', 'payment:verify'])).toBe(true);
    expect(hasAnyPermission(['user:read_self'], ['event:read', 'payment:verify'])).toBe(false);
  });
});
