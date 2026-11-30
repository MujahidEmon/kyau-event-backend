import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';

import { validate } from '../src/middlewares/validate.js';
import { errorHandler } from '../src/middlewares/error-handler.js';

function buildApp(schemas) {
  const app = express();
  app.use(express.json());
  app.post('/items/:id', validate(schemas), (req, res) => {
    res.json({
      body: req.body,
      params: req.params,
      validatedQuery: req.validated?.query ?? null,
    });
  });
  app.use(errorHandler);
  return app;
}

const schemas = {
  body: z.object({ name: z.string().min(2), count: z.coerce.number().int().positive() }),
  query: z.object({ page: z.coerce.number().int().min(1).default(1) }),
  params: z.object({ id: z.string().uuid() }),
};

const UUID = '11111111-2222-3333-4444-555555555555';

describe('validate middleware', () => {
  it('accepts valid body, query, and params', async () => {
    const app = buildApp(schemas);
    const res = await request(app)
      .post(`/items/${UUID}?page=2`)
      .send({ name: 'Ali', count: '3' });

    expect(res.status).toBe(200);
    expect(res.body.body).toEqual({ name: 'Ali', count: 3 });
    expect(res.body.params.id).toBe(UUID);
    expect(res.body.validatedQuery).toEqual({ page: 2 });
  });

  it('rejects invalid input with a 400 validation_error envelope', async () => {
    const app = buildApp(schemas);
    const res = await request(app).post('/items/not-a-uuid').send({ name: 'A', count: -1 });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'validation_error' });
    expect(Array.isArray(res.body.errors)).toBe(true);
    const fields = res.body.errors.map((e) => e.field);
    expect(fields).toContain('name');
    expect(fields).toContain('count');
    expect(fields).toContain('id');
    expect(res.body.errors[0]).toHaveProperty('code');
    expect(res.body.errors[0]).toHaveProperty('message');
  });

  it('applies query defaults', async () => {
    const app = buildApp(schemas);
    const res = await request(app).post(`/items/${UUID}`).send({ name: 'Ali', count: 1 });
    expect(res.body.validatedQuery).toEqual({ page: 1 });
  });
});
