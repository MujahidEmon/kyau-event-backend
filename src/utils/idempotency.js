import { createHash } from 'node:crypto';
import { getPrisma } from '../config/prisma.js';
import { ConflictError, UnauthorizedError, ValidationError } from './app-error.js';

const MAX_KEY_LENGTH = 200;

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = stableValue(value[key]);
    return sorted;
  }
  return value;
}

function hashRequest(body) {
  const serialized = JSON.stringify(stableValue(body ?? {}));
  return createHash('sha256').update(serialized).digest('hex');
}

/**
 * Claim an Idempotency-Key before a critical POST runs.
 *
 * Returns null when the request has no key. Otherwise:
 *   - { replayed: true, status, body } when the same key + payload already completed;
 *   - { replayed: false, complete(status, body), release() } when this request owns the claim.
 *
 * Failed requests release the claim so a corrected retry with the same key can run.
 */
export async function beginIdempotent(req, scope) {
  const rawKey = req.get('Idempotency-Key');
  if (rawKey === undefined || rawKey === null) return null;
  const key = String(rawKey).trim();
  if (!key) return null;
  if (key.length > MAX_KEY_LENGTH) {
    throw new ValidationError([
      { field: 'Idempotency-Key', code: 'too_long', message: `Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters` },
    ]);
  }
  const userId = req.auth?.userId;
  if (!userId) throw new UnauthorizedError();

  const requestHash = hashRequest(req.body);
  const prisma = getPrisma();

  try {
    const record = await prisma.idempotencyRecord.create({
      data: { userId, scope, key, requestHash, status: 'IN_PROGRESS' },
      select: { id: true },
    });
    return {
      replayed: false,
      complete: async (responseStatus, body) => {
        const normalized = JSON.parse(JSON.stringify(body));
        try {
          await prisma.idempotencyRecord.updateMany({
            where: { id: record.id, status: 'IN_PROGRESS' },
            data: {
              status: 'COMPLETED',
              responseStatus,
              responseBody: normalized,
              completedAt: new Date(),
            },
          });
        } catch {
          // The business write has already committed. A failure to record the
          // replay response must not turn the request into a client error or
          // trigger a release that allows duplicate execution.
        }
        return normalized;
      },
      release: async () => {
        // Only release an in-progress claim; never delete a completed record.
        await prisma.idempotencyRecord
          .deleteMany({ where: { id: record.id, status: 'IN_PROGRESS' } })
          .catch(() => {});
      },
    };
  } catch (err) {
    if (err?.code !== 'P2002') throw err;

    const existing = await prisma.idempotencyRecord.findUnique({
      where: { userId_scope_key: { userId, scope, key } },
    });
    if (!existing) throw err;
    if (existing.requestHash !== requestHash) {
      throw new ConflictError(
        'This Idempotency-Key was already used with a different request',
        'idempotency_key_conflict',
      );
    }
    if (existing.status === 'COMPLETED') {
      return { replayed: true, status: existing.responseStatus ?? 200, body: existing.responseBody };
    }
    // Never re-execute an in-progress key: the original request may still be
    // committing, and a second run could duplicate the business effect.
    throw new ConflictError(
      'A request with this Idempotency-Key is still in progress',
      'idempotency_in_progress',
    );
  }
}
