import { defineConfig } from 'vitest/config';

// The Prisma client loads `.env` on import. Values set here (even blank ones)
// win over `.env`, so tests can never reach the developer's real database, send
// real email, or upload to real storage. Tests use TEST_DATABASE_URL only.
const ISOLATED_ENV = {
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  RESEND_API_KEY: '',
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
  EXPO_ACCESS_TOKEN: '',
  REDIS_URL: '',
};

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      ...ISOLATED_ENV,
    },
    // Integration tests share one PostgreSQL instance and several perform bcrypt
    // hashing (expensive by design). Under full-suite parallelism the default
    // 5s can be exceeded by scheduling contention rather than slowness.
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      include: ['src/**/*.js'],
    },
  },
});
