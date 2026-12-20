import { describe, it, expect } from 'vitest';
import { renderEmail, renderTicketEmail, renderCertificateEmail } from '../src/modules/email/email.templates.js';
import { processOutbox } from '../src/modules/email/email.service.js';
import { env } from '../src/config/env.js';

describe('email templates', () => {
  it('ticket email attaches a QR image and includes the event details', async () => {
    const rendered = await renderTicketEmail({
      participantName: 'Ayesha Rahman',
      eventTitle: 'Annual Research Seminar',
      eventDate: '2026-12-20T09:00:00Z',
      venue: 'Main Auditorium',
      registrationId: '11111111-1111-4111-8111-111111111111',
      ticketToken: 'opaque-ticket-token-value',
    });

    const qr = rendered.attachments.find(
      (attachment) => attachment.contentId === 'ticket-qr',
    );
    expect(qr).toBeTruthy();
    expect(qr.filename).toBe('ticket-qr.png');
    expect(qr.content.length).toBeGreaterThan(100);
    expect(rendered.html).toContain('Annual Research Seminar');
    expect(rendered.html).toContain('Main Auditorium');
    // The raw token must not be embedded in the HTML body.
    expect(rendered.html).not.toContain('opaque-ticket-token-value');
  });

  it('ticket email omits the QR attachment when no token is available', async () => {
    const rendered = await renderTicketEmail({ participantName: 'X', eventTitle: 'Y' });
    expect(rendered.attachments.some((attachment) => attachment.contentId === 'ticket-qr')).toBe(
      false,
    );
  });

  it('escapes HTML in certificate email content', async () => {
    const rendered = await renderCertificateEmail({
      recipientName: '<script>alert(1)</script>',
      eventTitle: 'Workshop',
      certificateNumber: 'KYAU-ABC123',
      issuedAt: '2026-12-01T00:00:00Z',
      verifyUrl: 'https://example.edu/verify/abc',
    });
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).toContain('KYAU-ABC123');
  });

  it('rejects an unknown template', async () => {
    await expect(renderEmail('nope', {})).rejects.toThrow(/Unknown email template/);
  });
});

describe('email outbox without a provider', () => {
  it('is a no-op when no email provider is configured', async () => {
    const previousKey = env.RESEND_API_KEY;
    const previousHost = env.SMTP_HOST;
    env.RESEND_API_KEY = undefined;
    env.SMTP_HOST = undefined;
    try {
      const result = await processOutbox();
      expect(result).toMatchObject({ processed: 0, skipped: true });
    } finally {
      env.RESEND_API_KEY = previousKey;
      env.SMTP_HOST = previousHost;
    }
  });
});
