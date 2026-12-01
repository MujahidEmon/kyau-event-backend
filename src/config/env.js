import { existsSync } from 'node:fs';
import { z } from 'zod';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

// Treat blank env vars (e.g. DATABASE_URL="") as unset.
const optionalString = (schema) =>
  z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  CORS_ORIGINS: z.string().default('*'),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),

  // Optional shared rate-limit store. When set, limits aggregate across every
  // instance behind a load balancer. Left empty for a single-instance deploy,
  // which uses an in-memory store.
  REDIS_URL: optionalString(z.string().url()),

  DATABASE_URL: optionalString(z.string().url()),

  JWT_ACCESS_SECRET: optionalString(z.string().min(16)),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_SECRET: optionalString(z.string().min(16)),
  JWT_REFRESH_TTL: z.string().default('7d'),

  CLOUDINARY_CLOUD_NAME: optionalString(z.string()),
  CLOUDINARY_API_KEY: optionalString(z.string()),
  CLOUDINARY_API_SECRET: optionalString(z.string()),
});

function parseCorsOrigins(value) {
  if (value.trim() === '*') {
    return '*';
  }
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function formatIssues(error) {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

export function loadEnv(source = process.env) {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${formatIssues(parsed.error)}`);
  }

  const env = parsed.data;

  return {
    ...env,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    rateLimit: {
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      max: env.RATE_LIMIT_MAX,
    },
  };
}

export const env = loadEnv();

export { booleanish };
