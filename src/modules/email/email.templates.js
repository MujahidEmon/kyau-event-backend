import QRCode from 'qrcode';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const LOGO_PATH = fileURLToPath(
  new URL('../../../assets/email-logo.jpg', import.meta.url),
);
const WATERMARK_PATH = fileURLToPath(
  new URL('../../../assets/email-watermark.jpg', import.meta.url),
);
let cachedLogo;
let cachedWatermark;

async function loadLogoAttachment() {
  if (cachedLogo !== undefined) return cachedLogo;
  try {
    const buffer = await readFile(LOGO_PATH);
    cachedLogo = {
      filename: 'kyau-events-logo.jpg',
      content: buffer.toString('base64'),
      contentType: 'image/jpeg',
      contentId: 'app-logo',
    };
  } catch {
    cachedLogo = null;
  }
  return cachedLogo;
}

async function loadWatermarkAttachment() {
  if (cachedWatermark !== undefined) return cachedWatermark;
  try {
    const buffer = await readFile(WATERMARK_PATH);
    cachedWatermark = {
      filename: 'kyau-events-watermark.jpg',
      content: buffer.toString('base64'),
      contentType: 'image/jpeg',
      contentId: 'app-watermark',
    };
  } catch {
    cachedWatermark = null;
  }
  return cachedWatermark;
}

const FONT =
  "'Segoe UI',-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif";
const COLORS = {
  canvas: '#ECF2EF',
  surface: '#FFFFFF',
  surface2: '#F7FAF8',
  ink: '#0D1A12',
  ink2: '#2F4036',
  ink3: '#526156',
  line: '#E1EAE4',
  brand: '#0F8943',
  brandStrong: '#0B6C34',
  brandInk: '#083F20',
  brandWash: '#EAF5EE',
  accent: '#DB6016',
  accentWash: '#FDF1E8',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(value, timeZone = 'Asia/Dhaka') {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

function layout({
  badge = 'KYAU EVENTS',
  eyebrow = '',
  heading,
  intro,
  rows = [],
  extraHtml = '',
  ctaUrl = null,
  ctaLabel = 'Open dashboard',
  footer = '',
  logo = null,
  watermark = null,
}) {
  const logoUrl = logo ? 'cid:app-logo' : null;
  const watermarkUrl = watermark ? 'cid:app-watermark' : null;
  const details = rows
    .filter((row) => row && row.value !== undefined && row.value !== null && row.value !== '')
    .map(
      ({ label, value, mono = false }) => `
        <tr>
          <td style="padding:10px 16px;color:${COLORS.ink3};font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;vertical-align:top;white-space:nowrap;width:34%;">${escapeHtml(label)}</td>
          <td style="padding:10px 16px;color:${COLORS.ink};font-size:14px;font-weight:600;line-height:1.5;${mono ? 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.02em;' : ''}">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join('');

  const brandMark = logoUrl
    ? `<td width="48" valign="middle" style="padding-right:12px;">
         <div style="width:42px;height:42px;border-radius:12px;background:${COLORS.surface};padding:3px;box-sizing:border-box;">
           <img src="${logoUrl}" width="36" height="36" alt="KYAU Events" style="display:block;border:0;outline:0;text-decoration:none;" />
         </div>
       </td>`
    : '';

  const cta = ctaUrl
    ? `<tr><td style="padding:22px 28px 0;" align="left">
         <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background-color:${COLORS.brandInk};background-image:linear-gradient(135deg,#083F20 0%,#0B6C34 55%,#0F8943 100%);color:#FFFDF7;font-size:13px;font-weight:700;text-decoration:none;">${escapeHtml(ctaLabel)} &rarr;</a>
       </td></tr>`
    : '';

  const heroWatermark = watermarkUrl
    ? `<td width="128" valign="top" align="right" style="padding-left:16px;">
         <img src="${watermarkUrl}" width="118" height="118" alt="" style="display:block;margin-left:auto;border:0;outline:0;" />
       </td>`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <title>${escapeHtml(heading)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:${COLORS.canvas};background-image:linear-gradient(180deg,#E7F0EB 0%,#F3F8F5 100%);font-family:${FONT};color:${COLORS.ink};">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:${COLORS.canvas};background-image:linear-gradient(180deg,#E7F0EB 0%,#F3F8F5 100%);padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:640px;background:${COLORS.surface};border-radius:24px;overflow:hidden;">
            <tr><td style="height:5px;line-height:5px;font-size:0;background-color:${COLORS.accent};background-image:linear-gradient(90deg,#0F8943 0%,#3DBE7C 44%,#F3742C 100%);">&nbsp;</td></tr>

            <tr>
              <td style="background-color:${COLORS.brandInk};background-image:radial-gradient(120% 150% at 94% -10%, rgba(255,163,116,.42), transparent 50%), linear-gradient(135deg,#042512 0%,#083F20 40%,#0B6C34 76%,#0F8943 100%);padding:20px 28px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    ${brandMark}
                    <td valign="middle">
                      <div style="color:#FFFFFF;font-size:16px;font-weight:700;letter-spacing:-.01em;line-height:1.2;">KYAU Events</div>
                      <div style="color:rgba(255,255,255,.64);font-size:11px;margin-top:3px;letter-spacing:.02em;">Khwaja Yunus Ali University</div>
                    </td>
                    <td align="right" valign="middle">
                      <span style="display:inline-block;padding:6px 10px;border-radius:999px;background-color:rgba(255,255,255,.12);background-image:linear-gradient(135deg,rgba(255,255,255,.22),rgba(255,255,255,.06));color:#EFF7F1;font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;">${escapeHtml(badge)}</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:28px 28px 4px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td valign="top">
                      ${eyebrow ? `<div style="color:${COLORS.brandStrong};font-size:10.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;margin-bottom:8px;">${escapeHtml(eyebrow)}</div>` : ''}
                      <h1 style="margin:0;color:${COLORS.ink};font-size:26px;line-height:1.2;font-weight:700;letter-spacing:-.02em;">${escapeHtml(heading)}</h1>
                      <p style="margin:10px 0 0;color:${COLORS.ink2};font-size:14px;line-height:1.65;">${escapeHtml(intro)}</p>
                    </td>
                    ${heroWatermark}
                  </tr>
                </table>
              </td>
            </tr>

            ${
              details
                ? `<tr>
                    <td style="padding:20px 28px 0;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7FAF8;background-image:linear-gradient(160deg,#F9FCFA 0%,#F1F7F3 100%);border-radius:16px;border-collapse:separate;overflow:hidden;">
                        ${details}
                      </table>
                    </td>
                  </tr>`
                : ''
            }

            ${extraHtml}
            ${cta}

            ${
              footer
                ? `<tr>
                    <td style="padding:22px 28px 0;">
                      <p style="margin:0;color:${COLORS.ink3};font-size:12.5px;line-height:1.65;">${footer}</p>
                    </td>
                  </tr>`
                : ''
            }

            ${
              watermarkUrl
                ? `<tr>
                    <td align="center" style="padding:18px 28px 0;">
                      <img src="${watermarkUrl}" width="96" height="96" alt="" style="display:block;border:0;" />
                    </td>
                  </tr>`
                : ''
            }

            <tr>
              <td style="padding:18px 28px 22px;background-color:#F2F8F4;background-image:linear-gradient(180deg,#F7FAF8 0%,#ECF4EF 100%);">
                <div style="color:${COLORS.ink3};font-size:11.5px;line-height:1.6;">
                  Sent by <strong style="color:${COLORS.brandStrong};">KYAU Events</strong> · Khwaja Yunus Ali University<br />
                  This message is part of the university event management system.
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/**
 * Ticket email. The QR image is generated from the opaque ticket token and
 * embedded inline (cid) plus attached as a PNG fallback; the raw token is never
 * written into the HTML body.
 */
export async function renderTicketEmail(payload = {}) {
  const attachments = [];
  const logo = await loadLogoAttachment();
  const watermark = await loadWatermarkAttachment();
  if (logo) attachments.push(logo);
  if (watermark) attachments.push(watermark);

  const qrData = payload.qrDataUrl ?? null;
  if (payload.ticketToken) {
    const qr = await QRCode.toBuffer(String(payload.ticketToken), {
      type: 'png',
      width: 380,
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

  const timeZone = payload.timezone || 'Asia/Dhaka';
  const dateLine = payload.eventEnd
    ? `${formatDate(payload.eventDate, timeZone)} – ${formatDate(payload.eventEnd, timeZone)}`
    : formatDate(payload.eventDate, timeZone);
  const venueLine = [payload.venue, payload.venueLocation].filter(Boolean).join(' · ');
  const reference = payload.registrationId
    ? String(payload.registrationId).slice(0, 8).toUpperCase()
    : '';

  const qrBlock = payload.ticketToken
    ? `
      <tr>
        <td align="center" style="padding:22px 28px 0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#EAF5EE;background-image:linear-gradient(160deg,#F4FBF7 0%,#E2F2E8 100%);border-radius:20px;">
            <tr>
              <td align="center" style="padding:22px 20px 20px;">
                <div style="font-size:10.5px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:${COLORS.brandStrong};">Entry pass</div>
                <div style="margin-top:14px;display:inline-block;padding:12px;border-radius:18px;background-color:${COLORS.surface};background-image:linear-gradient(160deg,#FFFFFF 0%,#F6FBF8 100%);">
                  <img src="${qrData || 'cid:ticket-qr'}" width="220" height="220" alt="Event entry QR code" style="display:block;border:0;outline:0;border-radius:6px;" />
                </div>
                <div style="margin-top:12px;color:${COLORS.ink2};font-size:12.5px;font-weight:600;">Show this QR code at the entrance for check-in.</div>
                <div style="margin-top:4px;color:${COLORS.ink3};font-size:11.5px;">Single-use ticket · Contains no personal information</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : '';

  const html = layout({
    badge: 'E-Ticket',
    eyebrow: 'Registration confirmed',
    heading: 'Your event ticket is ready',
    intro: `Hello ${payload.participantName ?? 'participant'}, your registration is confirmed. Keep this ticket handy for entry.`,
    rows: [
      { label: 'Event', value: payload.eventTitle ?? '' },
      { label: 'Date & time', value: dateLine },
      { label: 'Venue', value: venueLine || 'See event details' },
      ...(payload.departmentName ? [{ label: 'Department', value: payload.departmentName }] : []),
      ...(reference ? [{ label: 'Reference', value: reference, mono: true }] : []),
    ],
    extraHtml: qrBlock,
    ctaUrl: payload.appUrl,
    ctaLabel: 'Open your dashboard',
    footer:
      'Present the QR code on arrival. The code is single-use and stays private to this registration. If you need help, contact the event organizer through your dashboard.',
    logo,
    watermark,
  });

  return { html, attachments };
}

/** Certificate-issued email with the branded PDF certificate attached. */
export async function renderCertificateEmail(payload = {}) {
  const logo = await loadLogoAttachment();
  const watermark = await loadWatermarkAttachment();
  const hasAttachment = Boolean(payload.pdfBase64);
  const html = layout({
    badge: 'Certificate',
    eyebrow: 'Certificate issued',
    heading: 'Your certificate is ready',
    intro: hasAttachment
      ? `Hello ${payload.recipientName ?? 'participant'}, congratulations on attending ${payload.eventTitle ?? 'the event'}. Your PDF certificate is attached to this email.`
      : `Hello ${payload.recipientName ?? 'participant'}, your certificate has been issued.`,
    rows: [
      { label: 'Event', value: payload.eventTitle ?? '' },
      { label: 'Certificate No.', value: payload.certificateNumber ?? '', mono: true },
      { label: 'Issued', value: formatDate(payload.issuedAt) },
    ],
    ctaUrl: payload.verifyUrl,
    ctaLabel: 'Verify certificate',
    footer: payload.verifyUrl
      ? `Verify this certificate at: <span style="word-break:break-all;">${escapeHtml(payload.verifyUrl)}</span>`
      : 'Sign in to your dashboard to download your certificate.',
    logo,
    watermark,
  });

  const attachments = [];
  if (logo) attachments.push(logo);
  if (watermark) attachments.push(watermark);
  if (hasAttachment) {
    attachments.push({
      filename:
        payload.pdfFilename ||
        `certificate-${payload.certificateNumber || 'KYAU'}.pdf`,
      content: payload.pdfBase64,
      contentType: 'application/pdf',
    });
  }
  return { html, attachments };
}

export async function renderEmail(template, payload) {
  if (template === 'ticket') return renderTicketEmail(payload);
  if (template === 'certificate') return renderCertificateEmail(payload);
  throw new Error(`Unknown email template: ${template}`);
}
