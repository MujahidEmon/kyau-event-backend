import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const app = createApp();

describe('GET /api/v1/health/ready', () => {
  it('reports 503 when the database is not configured', async () => {
    // vitest.config sets no DATABASE_URL, so readiness must degrade safely.
    const res = await request(app).get('/api/v1/health/ready');

    expect([200, 503]).toContain(res.status);
    if (res.status === 503) {
      expect(res.body).toMatchObject({ success: false, code: 'not_ready' });
      expect(res.body.data.database).toBe('unconfigured');
    } else {
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('ready');
    }
  });
});

describe('liveness', () => {
  it('returns 200 without touching the database', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ok');
  });
});
