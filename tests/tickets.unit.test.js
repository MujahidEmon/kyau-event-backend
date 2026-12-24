import { describe, it, expect } from 'vitest';
import { generateOpaqueToken, hashToken } from '../src/utils/crypto.js';
import {
  ticketQrTokenForTicket,
  parseTicketQrToken,
  emailQrTokenForTicket,
  parseEmailQrToken,
} from '../src/modules/attendance/tickets.service.js';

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
  it('the token alphabet carries only opaque base64url characters and no separators', () => {
    for (let i = 0; i < 200; i += 1) {
      const payload = generateOpaqueToken(32);
      expect(payload).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(payload).not.toMatch(/[@\s:./]/);
      expect(payload).not.toMatch(/kyau|bkash|nagad|rocket/i);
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

describe('fixed signed ticket QR token', () => {
  const ticket = {
    id: '11111111-1111-4111-8111-111111111111',
    issuedAt: new Date('2026-12-23T10:00:00.123Z'),
  };

  it('is deterministic for the same ticket row, including ISO-string dates', () => {
    const fromDate = ticketQrTokenForTicket(ticket);
    const fromIso = ticketQrTokenForTicket({
      id: ticket.id,
      issuedAt: '2026-12-23T10:00:00.123Z',
    });
    expect(fromDate).toBe(fromIso);
    expect(fromDate).toBe(ticketQrTokenForTicket(ticket));
  });

  it('uses the same value for app and email', () => {
    expect(emailQrTokenForTicket(ticket)).toBe(ticketQrTokenForTicket(ticket));
    const parsed = parseTicketQrToken(ticketQrTokenForTicket(ticket));
    expect(parsed).toEqual({
      ticketId: ticket.id,
      issuedAtMs: new Date(ticket.issuedAt).getTime(),
    });
    expect(parseEmailQrToken(ticketQrTokenForTicket(ticket))).toEqual(parsed);
  });

  it('rejects a tampered token and changes on reissue', () => {
    const token = ticketQrTokenForTicket(ticket);
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(parseTicketQrToken(tampered)).toBeNull();
    expect(parseTicketQrToken('not-a-token')).toBeNull();

    const reissued = ticketQrTokenForTicket({
      id: '22222222-2222-4222-8222-222222222222',
      issuedAt: ticket.issuedAt,
    });
    expect(reissued).not.toBe(token);
  });
});
