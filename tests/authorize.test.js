import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';

import { authorize, requireAuth } from '../src/middlewares/authorize.js';
import { errorHandler } from '../src/middlewares/error-handler.js';

function appWith({ auth, required, options, check }) {
  const app = express();
  app.use((req, _res, next) => {
    req.auth = auth;
    next();
  });
  if (check !== undefined) {
    app.get('/x', authorize(required, { ...options, check }), (_req, res) => res.json({ ok: true }));
  } else {
    app.get('/x', authorize(required, options), (_req, res) => res.json({ ok: true }));
  }
  app.use(errorHandler);
  return app;
}

describe('requireAuth', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const app = express();
    app.get('/x', requireAuth(), (_req, res) => res.json({ ok: true }));
    app.use(errorHandler);

    const res = await request(app).get('/x');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('unauthenticated');
  });

  it('allows an authenticated principal', async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = { userId: 'u1', permissions: [] };
      next();
    });
    app.get('/x', requireAuth(), (_req, res) => res.json({ ok: true }));
    app.use(errorHandler);

    const res = await request(app).get('/x');
    expect(res.status).toBe(200);
  });
});

describe('authorize', () => {
  it('denies when permission is missing (403)', async () => {
    const app = appWith({ auth: { permissions: ['event:read'] }, required: 'payment:verify' });
    const res = await request(app).get('/x');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
  });

  it('allows when the permission is granted', async () => {
    const app = appWith({ auth: { permissions: ['payment:verify'] }, required: 'payment:verify' });
    const res = await request(app).get('/x');
    expect(res.status).toBe(200);
  });

  it('denies unauthenticated requests (401)', async () => {
    const app = appWith({ auth: undefined, required: 'event:read' });
    const res = await request(app).get('/x');
    expect(res.status).toBe(401);
  });

  it("supports mode 'any'", async () => {
    const app = appWith({
      auth: { permissions: ['registration:approve'] },
      required: ['payment:verify', 'registration:approve'],
      options: { mode: 'any' },
    });
    const res = await request(app).get('/x');
    expect(res.status).toBe(200);
  });

  it('applies an object-level check and denies when it returns false', async () => {
    const app = appWith({
      auth: { permissions: ['event:read'] },
      required: 'event:read',
      check: () => false,
    });
    const res = await request(app).get('/x');
    expect(res.status).toBe(403);
  });

  it('applies an async object-level check and allows when true', async () => {
    const app = appWith({
      auth: { permissions: ['event:read'] },
      required: 'event:read',
      check: async () => true,
    });
    const res = await request(app).get('/x');
    expect(res.status).toBe(200);
  });
});

describe('validate + authorize composition', () => {
  it('validates before reaching authorization', async () => {
    const app = express();
    app.use(express.json());
    const { validate } = await import('../src/middlewares/validate.js');
    app.post(
      '/x',
      validate({ body: z.object({ a: z.string() }) }),
      authorize('event:create'),
      (_req, res) => res.json({ ok: true }),
    );
    app.use(errorHandler);

    // invalid body without auth → validation error wins (400), not 401
    const bad = await request(app).post('/x').send({});
    expect(bad.status).toBe(400);

    // valid body, no auth → 401
    const noAuth = await request(app).post('/x').send({ a: 'ok' });
    expect(noAuth.status).toBe(401);
  });
});
