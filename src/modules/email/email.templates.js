import QRCode from 'qrcode';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout({ heading, intro, rows = [], footer = '' }) {
  const details = rows
    .map(
      ({ label, value }) => `
        <tr>
          <td style="padding:6px 12px;color:#64748b;font-size:13px;">${escapeHtml(label)}</td>
          <td style="padding:6px 12px;color:#0f172a;font-size:14px;font-weight:600;">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join('');

  return `<!doctype html>
<html>
  <body style="margin:0;background:#f1f5f9;font-family:Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:24px 0;">
      <tr><td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:12px;overflow:hidden;">
          <tr><td style="background:#0b2a5b;padding:20px 28px;color:#ffffff;font-size:18px;font-weight:700;">Khwaja Yunus Ali University</td></tr>
          <tr><td style="padding:28px;">
            <h1 style="margin:0 0 8px;color:#0f172a;font-size:22px;">${escapeHtml(heading)}</h1>
            <p style="margin:0 0 20px;color:#334155;font-size:14px;line-height:1.6;">${escapeHtml(intro)}</p>
            <table role="presentation" cellspacing="0" cellpadding="0" style="background:#f8fafc;border-radius:8px;width:100%;">${details}</table>
            ${footer ? `<p style="margin:20px 0 0;color:#475569;font-size:13px;line-height:1.6;">${footer}</p>` : ''}
          </td></tr>
          <tr><td style="padding:16px 28px;background:#f8fafc;color:#94a3b8;font-size:12px;">This message was sent by the KYAU Event Management System.</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

function formatDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Ticket email. The QR image is generated from the opaque ticket token and
 * attached; the token itself is never written into the HTML body.
 */
export async function renderTicketEmail(payload = {}) {
  const attachments = [];
  if (payload.ticketToken) {
    const qr = await QRCode.toBuffer(String(payload.ticketToken), {
      type: 'png',
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    attachments.push({
      filename: 'ticket-qr.png',
      content: qr.toString('base64'),
      contentType: 'image/png',
      contentId: 'ticket-qr',
    });
  }

  const html = layout({
    heading: 'Your event ticket',
    intro: `Hello ${payload.participantName ?? 'participant'}, your registration is confirmed.`,
    rows: [
      { label: 'Event', value: payload.eventTitle ?? '' },
      { label: 'Date', value: formatDate(payload.eventDate) },
      { label: 'Venue', value: payload.venue ?? 'See event details' },
      { label: 'Registration', value: payload.registrationId ?? '' },
    ],
    footer:
      'Show the attached QR code at the entrance. The code contains no personal information and can be used once. If you cannot open the attachment, sign in to the participant dashboard to display your ticket.',
  });

  return { html, attachments };
}

/** Certificate-issued email. Links are authenticated; no private URL is exposed. */
export async function renderCertificateEmail(payload = {}) {
  const html = layout({
    heading: 'Your certificate is ready',
    intro: `Hello ${payload.recipientName ?? 'participant'}, your certificate has been issued.`,
    rows: [
      { label: 'Event', value: payload.eventTitle ?? '' },
      { label: 'Certificate No.', value: payload.certificateNumber ?? '' },
      { label: 'Issued', value: formatDate(payload.issuedAt) },
    ],
    footer: payload.verifyUrl
      ? `Verify this certificate at: ${escapeHtml(payload.verifyUrl)}`
      : 'Sign in to your dashboard to download your certificate.',
  });

  return { html, attachments: [] };
}

export async function renderEmail(template, payload) {
  if (template === 'ticket') return renderTicketEmail(payload);
  if (template === 'certificate') return renderCertificateEmail(payload);
  throw new Error(`Unknown email template: ${template}`);
}
