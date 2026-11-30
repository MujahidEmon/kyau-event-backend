import { describe, it, expect } from 'vitest';
import { generateOpaqueToken, hashToken } from '../src/utils/crypto.js';

// The ticket token is generated with the same primitives used by the tickets
// service (generateOpaqueToken(32) + hashToken). These tests assert the
// properties the API depends on without needing a database.

describe('ticket token primitives', () => {
  it('generates a 256-bit URL-safe token', () => {
    const token = generateOpaqueToken(32);
    // 32 bytes base64url => 43 characters, no padding.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('tokens are unique across many generations', () => {
    const tokens = new Set();
    for (let i = 0; i < 2000; i += 1) tokens.add(generateOpaqueToken(32));
    expect(tokens.size).toBe(2000);
  });

  it('the stored value is a hash, not the token', () => {
    const token = generateOpaqueToken(32);
    const hash = hashToken(token);
    expect(hash).not.toBe(token);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe(hashToken(token)); // deterministic
  });

  it('has no padding characters that could break a QR/URL', () => {
    const token = generateOpaqueToken(32);
    expect(token).not.toContain('=');
    expect(token).not.toContain('+');
    expect(token).not.toContain('/');
  });
});

describe('QR payload safety', () => {
  // The payload is an opaque token only. Assert it cannot carry PII regardless
  // of how it is generated.
  const PII_PATTERNS = [
    /@/, // email
    /\b01[3-9]\d{8}\b/, // BD mobile
    /\b\d{6,}\b/, // long numeric ids (student id / trx)
    /kyau/i,
    /bkash|nagad|rocket/i,
  ];

  it('a payload produced by the token generator matches no PII pattern', () => {
    for (let i = 0; i < 200; i += 1) {
      const payload = generateOpaqueToken(32);
      for (const pattern of PII_PATTERNS) {
        expect(pattern.test(payload)).toBe(false);
      }
    }
  });

  it('the token encodes no structured data when decoded', () => {
    const token = generateOpaqueToken(32);
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    // Random bytes will not parse as JSON, so nothing is recoverable from the
    // payload. (Random bytes may contain any byte, including quotes.)
    expect(() => JSON.parse(decoded)).toThrow();
  });
});
