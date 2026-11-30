import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

// Disable rate limiting in tests unless explicitly enabled, so suites are
// deterministic. Production/staging always enforce limits.
const enabled = !env.isTest || process.env.RATE_LIMIT_IN_TESTS === 'true';

function makeLimiter({ windowMs, max, message, keyGenerator }) {
  if (!enabled) {
    return (_req, _res, next) => next();
  }
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator,
    handler: (_req, res) => {
      res.status(429).json({ success: false, message, code: 'rate_limited' });
    },
  });
}

/**
 * Login limiter: 5 attempts / minute per IP+identifier. Keyed by IP plus the
 * submitted identifier so one attacker cannot lock out a different user from a
 * shared IP, and brute-forcing a single account is throttled.
 */
export const loginLimiter = makeLimiter({
  windowMs: 60_000,
  max: 5,
  message: 'Too many login attempts, please try again later',
  keyGenerator: (req) => {
    const identifier = req.body?.email || req.body?.studentId || 'unknown';
    return `${req.ip}:${String(identifier).toLowerCase()}`;
  },
});

/** Refresh limiter: 30 / minute per IP. */
export const refreshLimiter = makeLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Too many refresh attempts, please try again later',
});

/** Sensitive authenticated endpoints (password change): 5 / 15 min per IP. */
export const sensitiveLimiter = makeLimiter({
  windowMs: 15 * 60_000,
  max: 5,
  message: 'Too many attempts, please try again later',
});
