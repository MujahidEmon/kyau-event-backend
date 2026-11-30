import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const app = createApp();

describe('GET /api/v1/health', () => {
  it('returns a healthy envelope', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      message: 'Service is healthy',
    });
    expect(res.body.data).toMatchObject({ status: 'ok' });
    expect(typeof res.body.data.uptime).toBe('number');
    expect(res.body.meta).toBeNull();
  });
});

describe('unknown routes', () => {
  it('returns a consistent 404 error envelope', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, code: 'not_found' });
  });
});

describe('response format', () => {
  it('serves the root envelope', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.name).toBe('kyau-event-backend');
  });
});
