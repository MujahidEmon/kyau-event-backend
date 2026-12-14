import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const suite = dbUrl ? describe : describe.skip;

let app;
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET ||= 'cors-access-secret-0123456789';
  // Pin the reflect-all mode this suite asserts on. A developer's local `.env`
  // may set an explicit origin allow-list (where credentials are legitimately
  // ON), so the suite must not depend on the ambient value. `loadEnvFile` does
  // not override variables already present in process.env, so this wins.
  process.env.CORS_ORIGINS = '*';
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

suite('CORS behaviour', () => {
  it('CORS1 (SEC-2 fixed): reflect-all origin must not allow credentials', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://attacker.example');

    // The origin may still be reflected (public API), but credentials must be
    // OFF when CORS_ORIGINS='*'.
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('CORS2 (SEC-2 fixed): preflight also withholds credentials', async () => {
    const res = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', 'https://attacker.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });
});
