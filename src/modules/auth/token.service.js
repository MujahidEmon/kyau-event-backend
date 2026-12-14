import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';

const ISSUER = 'kyau-event-api';
const AUDIENCE = 'kyau-event-clients';

function requireSecret(value, name) {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * Resolve a secret at call time rather than from the import-time `env` snapshot.
 *
 * `env` is parsed once when the module graph loads. Anything that sets a secret
 * afterwards (test harnesses, some process managers) would otherwise be
 * silently ignored and the first token operation would fail at runtime. Reading
 * `process.env` first keeps the two sources consistent.
 */
function resolveAccessSecret() {
  return requireSecret(process.env.JWT_ACCESS_SECRET || env.JWT_ACCESS_SECRET, 'JWT_ACCESS_SECRET');
}

/**
 * Sign a short-lived access token. The payload intentionally carries only
 * identity + the token version needed for revocation — never roles or
 * permissions, which are resolved server-side from the database.
 */
export function signAccessToken({ userId, tokenVersion }, { expiresIn = env.JWT_ACCESS_TTL } = {}) {
  const secret = resolveAccessSecret();
  return jwt.sign({ sub: userId, tv: tokenVersion }, secret, {
    expiresIn,
    issuer: ISSUER,
    audience: AUDIENCE,
  });
}

/**
 * Verify an access token. Throws jsonwebtoken errors (TokenExpiredError,
 * JsonWebTokenError) on failure — callers map these to 401.
 */
export function verifyAccessToken(token) {
  const secret = resolveAccessSecret();
  return jwt.verify(token, secret, { issuer: ISSUER, audience: AUDIENCE });
}

export { ISSUER, AUDIENCE };
