import { getPrisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';

// Never persist these into audit summaries.
const SENSITIVE_KEYS = new Set([
  'password',
  'passwordHash',
  'initialPassword',
  'currentPassword',
  'newPassword',
  'tokenVersion',
  'refreshToken',
  'accessToken',
  'token',
  'tokenHash',
  'reference',
  'referenceNormalized',
  'proofMediaId',
  'signedUrl',
  'proofUrl',
]);

/**
 * Recursively strip sensitive keys from an audit summary. Audit rows must never
 * contain passwords, tokens, or full document contents (PROJECT_CONTEXT §9).
 */
export function sanitizeSummary(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (depth > 5) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => sanitizeSummary(item, depth + 1));
  if (typeof value !== 'object') return value;

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key)) continue;
    out[key] = sanitizeSummary(val, depth + 1);
  }
  return out;
}

/**
 * Append an audit row. Pass a transaction client (`tx`) when the audit must be
 * atomic with the change it records.
 *
 * @param {object} entry
 * @param {object} [entry]
 * @param {string|null} entry.actorId
 * @param {string} entry.action           e.g. 'user.role.assign'
 * @param {string} entry.targetType       e.g. 'user'
 * @param {string|null} [entry.targetId]
 * @param {object|null} [entry.before]
 * @param {object|null} [entry.after]
 * @param {'SUCCESS'|'FAILURE'} [entry.outcome]
 * @param {string|null} [entry.ip]
 * @param {object} [client]               PrismaClient or transaction client
 */
export async function recordAudit(entry, client = getPrisma()) {
  const {
    actorId = null,
    action,
    targetType,
    targetId = null,
    before = null,
    after = null,
    outcome = 'SUCCESS',
    ip = null,
  } = entry;

  try {
    await client.auditLog.create({
      data: {
        actorId,
        action,
        targetType,
        targetId,
        beforeSummary: sanitizeSummary(before),
        afterSummary: sanitizeSummary(after),
        outcome,
        ip,
      },
    });
  } catch (err) {
    // Audit failures must be visible but must not silently corrupt the result.
    logger.error({ err, action, targetType, targetId }, 'audit_write_failed');
    throw err;
  }
}
