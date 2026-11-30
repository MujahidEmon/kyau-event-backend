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
 * Sign a short-lived access token. The payload intentionally carries only
 * identity + the token version needed for revocation — never roles or
 * permissions, which are resolved server-side from the database.
 */
export function signAccessToken({ userId, tokenVersion }, { expiresIn = env.JWT_ACCESS_TTL } = {}) {
  const secret = requireSecret(env.JWT_ACCESS_SECRET, 'JWT_ACCESS_SECRET');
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
  const secret = requireSecret(env.JWT_ACCESS_SECRET, 'JWT_ACCESS_SECRET');
  return jwt.verify(token, secret, { issuer: ISSUER, audience: AUDIENCE });
}

export { ISSUER, AUDIENCE };
