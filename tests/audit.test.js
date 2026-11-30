import { describe, it, expect } from 'vitest';
import { sanitizeSummary } from '../src/modules/audit-logs/audit.service.js';

describe('audit sanitizeSummary', () => {
  it('drops sensitive keys at any depth', () => {
    const cleaned = sanitizeSummary({
      fullName: 'Ali',
      passwordHash: '$2a$hash',
      nested: { refreshToken: 'abc', tokenVersion: 4, keep: true },
      list: [{ token: 'x', name: 'ok' }],
    });

    expect(cleaned).toEqual({
      fullName: 'Ali',
      nested: { keep: true },
      list: [{ name: 'ok' }],
    });
  });

  it('handles null and primitives', () => {
    expect(sanitizeSummary(null)).toBeNull();
    expect(sanitizeSummary('text')).toBe('text');
    expect(sanitizeSummary(42)).toBe(42);
  });

  it('truncates deeply nested structures', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 'too deep' } } } } } } };
    expect(JSON.stringify(sanitizeSummary(deep))).toContain('truncated');
  });
});
