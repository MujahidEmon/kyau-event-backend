import { describe, it, expect } from 'vitest';
import { loadEnv } from '../src/config/env.js';

describe('loadEnv', () => {
  it('applies defaults for a minimal environment', () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    expect(env.PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.isTest).toBe(true);
    expect(env.corsOrigins).toBe('*');
    expect(env.rateLimit).toEqual({ windowMs: 900000, max: 100 });
  });

  it('parses comma-separated CORS origins', () => {
    const env = loadEnv({ CORS_ORIGINS: 'http://a.com, http://b.com' });
    expect(env.corsOrigins).toEqual(['http://a.com', 'http://b.com']);
  });

  it('treats blank optional values as unset', () => {
    const env = loadEnv({ DATABASE_URL: '', JWT_ACCESS_SECRET: '   ' });
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.JWT_ACCESS_SECRET).toBeUndefined();
  });

  it('throws on invalid NODE_ENV', () => {
    expect(() => loadEnv({ NODE_ENV: 'staging' })).toThrow(/Invalid environment configuration/);
  });

  it('throws on an invalid DATABASE_URL', () => {
    expect(() => loadEnv({ DATABASE_URL: 'not-a-url' })).toThrow(/Invalid environment configuration/);
  });

  it('throws on a too-short JWT secret', () => {
    expect(() => loadEnv({ JWT_ACCESS_SECRET: 'short' })).toThrow(/Invalid environment configuration/);
  });

  it('coerces numeric settings', () => {
    const env = loadEnv({ PORT: '8123', RATE_LIMIT_MAX: '250' });
    expect(env.PORT).toBe(8123);
    expect(env.rateLimit.max).toBe(250);
  });
});
