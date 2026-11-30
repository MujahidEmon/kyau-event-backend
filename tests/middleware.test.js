import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';

import { requestId } from '../src/middlewares/request-id.js';
import { asyncHandler } from '../src/utils/async-handler.js';
import { errorHandler } from '../src/middlewares/error-handler.js';
import { AppError } from '../src/utils/app-error.js';

function app() {
  const instance = express();
  instance.use(requestId());
  instance.get('/id', (req, res) => res.json({ id: req.id }));
  instance.use(errorHandler);
  return instance;
}

describe('requestId middleware', () => {
  it('generates an id and echoes it in the response header', async () => {
    const res = await request(app()).get('/id');
    expect(res.status).toBe(200);
    expect(typeof res.body.id).toBe('string');
    expect(res.body.id.length).toBeGreaterThanOrEqual(8);
    expect(res.headers['x-request-id']).toBe(res.body.id);
  });

  it('trusts a well-formed inbound X-Request-Id', async () => {
    const res = await request(app()).get('/id').set('X-Request-Id', 'abc123def456');
    expect(res.body.id).toBe('abc123def456');
  });

  it('ignores a malformed inbound X-Request-Id', async () => {
    const res = await request(app()).get('/id').set('X-Request-Id', 'bad id with spaces');
    expect(res.body.id).not.toBe('bad id with spaces');
  });
});

describe('asyncHandler + error handler', () => {
  it('forwards async rejections to the error handler', async () => {
    const instance = express();
    instance.get(
      '/boom',
      asyncHandler(async () => {
        throw new AppError('nope', { status: 418, code: 'teapot' });
      }),
    );
    instance.use(errorHandler);

    const res = await request(instance).get('/boom');
    expect(res.status).toBe(418);
    expect(res.body).toMatchObject({ success: false, code: 'teapot' });
  });

  it('maps malformed JSON to a 400', async () => {
    const instance = express();
    instance.use(express.json());
    instance.post('/json', (_req, res) => res.json({ ok: true }));
    instance.use(errorHandler);

    const res = await request(instance)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send('{ "broken": ');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_json');
  });

  it('returns a generic 500 without leaking a stack in production', async () => {
    const instance = express();
    instance.get('/err', () => {
      throw new Error('secret internals');
    });
    instance.use(errorHandler);

    const res = await request(instance).get('/err');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, code: 'internal_error' });
    expect(res.body.stack).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('secret internals');
  });
});
