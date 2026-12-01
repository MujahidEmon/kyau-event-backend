import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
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
