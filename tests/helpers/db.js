// Integration test setup. Requires a real PostgreSQL via TEST_DATABASE_URL.
// The suite is skipped (not failed) when no database URL is configured.
export const TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';

export const hasTestDb = Boolean(TEST_DB_URL);

export function requireTestDb() {
  if (!hasTestDb) {
    throw new Error('TEST_DATABASE_URL is not configured; skipping integration tests.');
  }
}
