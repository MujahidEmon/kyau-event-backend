import { describe, it, expect } from 'vitest';
import { renderEmail, renderTicketEmail, renderCertificateEmail } from '../src/modules/email/email.templates.js';
import { processOutbox } from '../src/modules/email/email.service.js';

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

    expect(rendered.attachments).toHaveLength(1);
    expect(rendered.attachments[0].filename).toBe('ticket-qr.png');
    expect(rendered.attachments[0].content.length).toBeGreaterThan(100);
    expect(rendered.html).toContain('Annual Research Seminar');
    expect(rendered.html).toContain('Main Auditorium');
    // The raw token must not be embedded in the HTML body.
    expect(rendered.html).not.toContain('opaque-ticket-token-value');
  });

  it('ticket email omits the attachment when no token is available', async () => {
    const rendered = await renderTicketEmail({ participantName: 'X', eventTitle: 'Y' });
    expect(rendered.attachments).toHaveLength(0);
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
  it('is a no-op when RESEND_API_KEY is unset', async () => {
    const result = await processOutbox();
    expect(result).toMatchObject({ processed: 0, skipped: true });
  });
});
