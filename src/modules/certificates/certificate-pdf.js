import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
  renderToBuffer,
} from '@react-pdf/renderer';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const styles = StyleSheet.create({
  page: { padding: 24, backgroundColor: '#ffffff', fontFamily: 'Helvetica' },
  frame: {
    borderWidth: 1.5,
    borderColor: '#0b2a5b',
    paddingVertical: 22,
    paddingHorizontal: 34,
    height: '100%',
    position: 'relative',
  },
  innerRule: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    bottom: 8,
    borderWidth: 0.5,
    borderColor: '#c7a45a',
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  logo: { width: 52, height: 52, marginRight: 14 },
  university: { fontSize: 17, fontFamily: 'Helvetica-Bold', color: '#0b2a5b' },
  subtitle: { fontSize: 8.5, color: '#64748b', marginTop: 2, letterSpacing: 0.4 },
  title: {
    fontSize: 28,
    fontFamily: 'Helvetica-Bold',
    textAlign: 'center',
    color: '#0b2a5b',
    marginTop: 8,
    letterSpacing: 1.2,
  },
  intro: { textAlign: 'center', fontSize: 11, color: '#334155', marginTop: 16 },
  recipient: {
    textAlign: 'center',
    fontSize: 25,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    marginTop: 8,
  },
  recipientRule: {
    borderBottomWidth: 1,
    borderBottomColor: '#94a3b8',
    width: 330,
    alignSelf: 'center',
    marginTop: 5,
  },
  eventLabel: { textAlign: 'center', fontSize: 11, color: '#334155', marginTop: 14 },
  eventTitle: {
    textAlign: 'center',
    fontSize: 18,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
    marginTop: 5,
    paddingHorizontal: 30,
  },
  body: {
    textAlign: 'center',
    fontSize: 10,
    color: '#475569',
    marginTop: 10,
    lineHeight: 1.5,
    paddingHorizontal: 40,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginTop: 'auto',
    paddingTop: 12,
  },
  footerBlock: { width: '32%' },
  metaLabel: { fontSize: 7.5, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6 },
  metaValue: { fontSize: 9.5, color: '#0f172a', marginTop: 2 },
  signatureLine: { borderTopWidth: 0.8, borderTopColor: '#64748b', marginTop: 24, paddingTop: 4 },
  signatureRole: { fontSize: 8, color: '#64748b' },
  qrBlock: { width: '32%', alignItems: 'flex-end' },
  qr: { width: 66, height: 66 },
  qrCaption: { fontSize: 7, color: '#64748b', marginTop: 3 },
  verifyCode: { fontSize: 6.5, color: '#94a3b8', marginTop: 2 },
});

function loadLogoDataUri() {
  const candidates = [
    env.CERTIFICATE_LOGO_PATH,
    path.join(ROOT, 'KYAU Logo.png'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const bytes = readFileSync(candidate);
      return `data:image/png;base64,${bytes.toString('base64')}`;
    } catch {
      // Try the next candidate; a missing logo is not fatal.
    }
  }
  return null;
}

function formatIssued(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

async function buildQrDataUri(verificationCode) {
  const base = env.CERTIFICATE_VERIFY_BASE_URL || env.PUBLIC_APP_URL;
  const payload = base
    ? `${base.replace(/\/$/, '')}/api/v1/certificates/verify/${verificationCode}`
    : verificationCode;
  const buffer = await QRCode.toBuffer(payload, { type: 'png', width: 240, margin: 1 });
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/**
 * Render a branded A4-landscape certificate to a Buffer.
 *
 * @param {object} cert
 * @param {string} cert.title
 * @param {string} cert.recipientName
 * @param {string} cert.eventTitle
 * @param {string} [cert.body]
 * @param {string} [cert.participationType]
 * @param {string} cert.certificateNumber
 * @param {Date|string} cert.issuedAt
 * @param {string} cert.verificationCode
 * @returns {Promise<Buffer>}
 */
export async function renderCertificatePdf(cert) {
  const logo = loadLogoDataUri();
  const qr = await buildQrDataUri(cert.verificationCode);
  const body = cert.body || 'in recognition of active participation and successful completion of the programme.';

  const header = h(
    View,
    { style: styles.header },
    logo ? h(Image, { style: styles.logo, src: logo }) : null,
    h(
      View,
      null,
      h(Text, { style: styles.university }, 'Khwaja Yunus Ali University'),
      h(Text, { style: styles.subtitle }, 'OFFICE OF STUDENT AFFAIRS  ·  EVENT MANAGEMENT'),
    ),
  );

  const document = h(
    Document,
    { title: cert.certificateNumber, author: 'Khwaja Yunus Ali University' },
    h(
      Page,
      { size: 'A4', orientation: 'landscape', style: styles.page },
      h(
        View,
        { style: styles.frame },
        h(View, { style: styles.innerRule }),
        header,
        h(Text, { style: styles.title }, cert.title || 'Certificate of Participation'),
        h(Text, { style: styles.intro }, 'This is to certify that'),
        h(Text, { style: styles.recipient }, cert.recipientName || 'Participant'),
        h(View, { style: styles.recipientRule }),
        h(
          Text,
          { style: styles.eventLabel },
          `${cert.participationType || 'has successfully participated in'}`,
        ),
        h(Text, { style: styles.eventTitle }, cert.eventTitle || 'Event'),
        h(Text, { style: styles.body }, body),
        h(
          View,
          { style: styles.footer },
          h(
            View,
            { style: styles.footerBlock },
            h(Text, { style: styles.metaLabel }, 'Issued on'),
            h(Text, { style: styles.metaValue }, formatIssued(cert.issuedAt)),
            h(View, { style: styles.signatureLine }),
            h(Text, { style: styles.signatureRole }, 'Registrar / Authorized Signatory'),
          ),
          h(
            View,
            { style: styles.footerBlock },
            h(Text, { style: styles.metaLabel }, 'Certificate number'),
            h(Text, { style: styles.metaValue }, cert.certificateNumber || ''),
            h(View, { style: styles.signatureLine }),
            h(Text, { style: styles.signatureRole }, 'Head of Department / Event Chair'),
          ),
          h(
            View,
            { style: styles.qrBlock },
            h(Image, { style: styles.qr, src: qr }),
            h(Text, { style: styles.qrCaption }, 'Scan to verify'),
            h(Text, { style: styles.verifyCode }, cert.verificationCode || ''),
          ),
        ),
      ),
    ),
  );

  return renderToBuffer(document);
}
