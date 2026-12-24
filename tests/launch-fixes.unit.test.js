import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { parseTrustProxy } from '../src/config/env.js';
import { detectFileType } from '../src/modules/media/media.provider.js';
import { isEmailConfigured } from '../src/modules/email/email.service.js';
import { renderCertificatePdf } from '../src/modules/certificates/certificate-pdf.js';
import { errorHandler } from '../src/middlewares/error-handler.js';
import { createApp } from '../src/app.js';
import { PNG_BYTES } from './helpers/files.js';

describe('test isolation', () => {
  it('never has a real email provider, whatever .env contains', async () => {
    await import('@prisma/client'); // loads .env
    expect(process.env.SMTP_HOST).toBe('');
    expect(process.env.RESEND_API_KEY).toBe('');
    expect(process.env.CLOUDINARY_API_KEY).toBe('');
    expect(isEmailConfigured()).toBe(false);
  });
});

describe('trust proxy', () => {
  const clientIp = async (setting, forwarded) => {
    const app = express();
    app.set('trust proxy', setting);
    app.get('/', (req, res) => res.json({ ip: req.ip }));
    return (await request(app).get('/').set('X-Forwarded-For', forwarded)).body.ip;
  };

  it('production finds the client behind Cloudflare and private hops', async () => {
    const setting = parseTrustProxy(undefined, true);
    // client, Cloudflare edge, host's internal proxy
    expect(await clientIp(setting, '103.99.1.2, 172.68.10.5, 10.20.1.1')).toBe('103.99.1.2');
    // An address the client made up is ignored.
    expect(await clientIp(setting, '1.1.1.1, 103.99.1.2, 172.68.10.5')).toBe('103.99.1.2');
  });

  it('is off in development and can be overridden', () => {
    expect(parseTrustProxy(undefined, false)).toBe(false);
    expect(parseTrustProxy('false', true)).toBe(false);
    expect(parseTrustProxy('2', true)).toBe(2);
    expect(parseTrustProxy('10.0.0.0/8, loopback', true)).toEqual(['10.0.0.0/8', 'loopback']);
  });
});

describe('upload signatures', () => {
  it('recognises the allowed types and nothing else', () => {
    expect(detectFileType(PNG_BYTES)).toBe('image/png');
    expect(detectFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectFileType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(detectFileType(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(detectFileType(Buffer.from('<script>alert(1)</script>'))).toBeNull();
    expect(detectFileType(Buffer.alloc(0))).toBeNull();
  });
});

describe('error responses', () => {
  const respond = async (err) => {
    const app = express();
    app.get('/', (_req, _res, next) => next(err));
    app.use(errorHandler);
    return request(app).get('/');
  };

  it.each([
    ['P2002', 409],
    ['P2003', 422],
    ['P2023', 400],
    ['P2025', 404],
  ])('maps database error %s to %i', async (code, status) => {
    expect((await respond(Object.assign(new Error('db'), { code }))).status).toBe(status);
  });

  it('answers a malformed URL with 400', async () => {
    expect((await request(createApp()).get('/api/v1/events/%E0%A4%A')).status).toBe(400);
  });
});

describe('certificate PDF', () => {
  it('embeds the Bangla font only when the text needs it', async () => {
    const base = { eventTitle: 'Seminar', certificateNumber: 'K1', issuedAt: new Date(), verificationCode: 'abc' };
    const latin = await renderCertificatePdf({ ...base, recipientName: 'Priya' });
    const bangla = await renderCertificatePdf({ ...base, recipientName: 'প্রিয়া চন্দ্র' });
    expect(latin.includes('NotoSansBengali')).toBe(false);
    expect(bangla.includes('NotoSansBengali')).toBe(true);
  });
});
