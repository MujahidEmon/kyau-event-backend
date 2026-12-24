import { existsSync } from 'node:fs';
import { z } from 'zod';

const runningTests =
  Boolean(process.env.VITEST) ||
  process.env.NODE_ENV === 'test' ||
  String(process.env.npm_lifecycle_event ?? '').startsWith('test');

if (
  !runningTests &&
  typeof process.loadEnvFile === 'function' &&
  existsSync('.env')
) {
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
  PORT_FALLBACK: z.coerce.number().int().positive().default(4002),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  CORS_ORIGINS: z.string().default('*'),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),

  // Which reverse proxies may set X-Forwarded-For. Unset: private networks and
  // Cloudflare in production (covers Render), none in development. Override with
  // a hop count, a comma-separated list of addresses/subnets, or "false".
  TRUST_PROXY: optionalString(z.string()),

  // Optional shared rate-limit store. When set, limits aggregate across every
  // instance behind a load balancer. Left empty for a single-instance deploy,
  // which uses an in-memory store.
  REDIS_URL: optionalString(z.string().url()),

  DATABASE_URL: optionalString(z.string().url()),

  JWT_ACCESS_SECRET: optionalString(z.string().min(16)),
  JWT_ACCESS_TTL: z.string().default('15m'),
  // Refresh tokens are opaque random values (not JWTs), so they are hashed and
  // looked up — there is no signing secret to configure for them.
  JWT_REFRESH_TTL: z.string().default('7d'),

  CLOUDINARY_CLOUD_NAME: optionalString(z.string()),
  CLOUDINARY_API_KEY: optionalString(z.string()),
  CLOUDINARY_API_SECRET: optionalString(z.string()),

  // D-1 resolved: admin-created accounts by default. Public self-registration is
  // opt-in; when enabled it creates PENDING accounts that require activation.
  ALLOW_SELF_REGISTRATION: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((value) => value === 'true' || value === '1'),

  // Email delivery (Resend). Optional: without an API key, emails are recorded
  // as SKIPPED and logged rather than failing a registration/ticket workflow.
  RESEND_API_KEY: optionalString(z.string().min(8)),
  RESEND_FROM_EMAIL: z.string().default('KYAU Events <onboarding@resend.dev>'),

  // Optional SMTP delivery (e.g. Gmail App Password or Brevo SMTP). When
  // SMTP_HOST is set it is used instead of Resend and needs no custom domain.
  SMTP_HOST: optionalString(z.string()),
  SMTP_PORT: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().positive().default(587),
  ),
  SMTP_SECURE: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(['true', 'false', '1', '0']).default('false').transform((value) => value === 'true' || value === '1'),
  ),
  SMTP_USER: optionalString(z.string()),
  SMTP_PASS: optionalString(z.string()),
  SMTP_FROM: optionalString(z.string()),

  // Expo push notifications. Optional access token for higher Expo Push API
  // rate limits; the endpoint override is primarily for tests/local mocks.
  EXPO_ACCESS_TOKEN: optionalString(z.string().min(8)),
  EXPO_PUSH_URL: optionalString(z.string().url()),

  // Public base URL used in emails and certificate QR links.
  PUBLIC_APP_URL: optionalString(z.string().url()),
  CERTIFICATE_VERIFY_BASE_URL: optionalString(z.string().url()),
  // Path to the KYAU logo embedded in generated certificates. Defaults to the
  // repository-root asset at render time when unset.
  CERTIFICATE_LOGO_PATH: optionalString(z.string()),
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

// Cloudflare edge ranges (https://www.cloudflare.com/ips/). Render serves web
// services through Cloudflare, so the client address sits behind one of these.
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
  '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

/** Express `trust proxy` value. Never `true`: that lets clients fake their IP. */
export function parseTrustProxy(value, isProduction) {
  if (value === undefined) {
    return isProduction ? ['loopback', 'linklocal', 'uniquelocal', ...CLOUDFLARE_RANGES] : false;
  }
  const trimmed = value.trim();
  if (trimmed === 'false' || trimmed === '0') return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed.split(',').map((entry) => entry.trim()).filter(Boolean);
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

  // Fail fast in production. Without these the process would start happily and
  // then return 500 on the first login/payment instead of surfacing the
  // misconfiguration at deploy time.
  if (env.NODE_ENV === 'production') {
    const missing = [];
    if (!env.DATABASE_URL) missing.push('DATABASE_URL');
    if (!env.JWT_ACCESS_SECRET) missing.push('JWT_ACCESS_SECRET');
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      missing.push('CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET');
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing required environment variable(s) in production: ${missing.join(', ')}`,
      );
    }
  }

  return {
    ...env,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    trustProxy: parseTrustProxy(env.TRUST_PROXY, env.NODE_ENV === 'production'),
    rateLimit: {
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      max: env.RATE_LIMIT_MAX,
    },
  };
}

export const env = loadEnv();

export { booleanish };
