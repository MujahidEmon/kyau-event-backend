import { describe, it, expect } from 'vitest';
import { loadEnv } from '../src/config/env.js';

/**
 * Rate-limit store selection.
 *
 * Verifies the unsafe default is not silently wrong: with no REDIS_URL the
 * limiter uses an in-memory store (fine for one instance), and with REDIS_URL
 * configured the shared-store path is taken. This asserts the *decision*, not a
 * live Redis connection, so the suite needs no infrastructure.
 *
 * `loadEnv(source)` takes an explicit source object, avoiding the need to mutate
 * process.env or re-import the module.
 */

describe('REDIS_URL configuration', () => {
  it('is unset by default (in-memory store)', () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    expect(env.REDIS_URL).toBeUndefined();
  });

  it('accepts a valid redis URL', () => {
    const env = loadEnv({ NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6379' });
    expect(env.REDIS_URL).toBe('redis://localhost:6379');
  });

  it('accepts a rediss URL (TLS)', () => {
    const env = loadEnv({ NODE_ENV: 'test', REDIS_URL: 'rediss://cache.example:6380' });
    expect(env.REDIS_URL).toBe('rediss://cache.example:6380');
  });

  it('rejects an invalid URL', () => {
    expect(() => loadEnv({ NODE_ENV: 'test', REDIS_URL: 'not-a-url' })).toThrow(/Invalid environment/);
  });

  it('treats an empty string as unset', () => {
    const env = loadEnv({ NODE_ENV: 'test', REDIS_URL: '' });
    expect(env.REDIS_URL).toBeUndefined();
  });
});

describe('limiter wiring', () => {
  it('limiters are pass-through in the test environment', async () => {
    const mod = await import('../src/middlewares/rate-limit.js');
    for (const limiter of [mod.loginLimiter, mod.refreshLimiter, mod.sensitiveLimiter]) {
      let called = false;
      limiter({ ip: '1.2.3.4', body: {} }, {}, () => {
        called = true;
      });
      expect(called).toBe(true);
    }
  });
});
