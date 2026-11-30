import { z } from 'zod';
import { ValidationError } from './app-error.js';

export const PAGINATION = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_LIMIT: 100,
});

// Reusable Zod schema for list-endpoint query strings. Coerces strings to
// numbers; `.passthrough()` keeps endpoint-specific filters intact.
export const paginationQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(PAGINATION.DEFAULT_PAGE),
    limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_LIMIT).default(PAGINATION.DEFAULT_LIMIT),
    sort: z.string().trim().min(1).optional(),
  })
  .passthrough();

function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Derive skip/take from a (validated or raw) query object.
 * Values are clamped defensively even without the Zod schema.
 */
export function getPagination(query = {}, { defaultLimit = PAGINATION.DEFAULT_LIMIT, maxLimit = PAGINATION.MAX_LIMIT } = {}) {
  const page = toPositiveInt(query.page, PAGINATION.DEFAULT_PAGE);
  const limit = Math.min(toPositiveInt(query.limit, defaultLimit), maxLimit);
  return { page, limit, skip: (page - 1) * limit, take: limit };
}

/** Build the `meta` block for paginated list responses. */
export function buildPaginationMeta({ page, limit, total }) {
  const safeLimit = limit > 0 ? limit : 0;
  const totalPages = safeLimit > 0 ? Math.ceil(total / safeLimit) : 0;
  return { page, limit, total, totalPages };
}

/**
 * Convert a comma-separated sort string into a Prisma `orderBy` array.
 *
 * - `sort=startAt`        → [{ startAt: 'asc' }]
 * - `sort=-startAt,title` → [{ startAt: 'desc' }, { title: 'asc' }]
 *
 * Only allow-listed fields are accepted; anything else raises a 400.
 * Sorting is never derived from arbitrary client input.
 */
export function buildOrderBy(sort, allowedFields, { defaultSort = null } = {}) {
  const allowed = new Set(allowedFields);
  const raw = String(sort ?? defaultSort ?? '').trim();
  if (!raw) {
    return undefined;
  }

  const orderBy = [];
  for (const token of raw.split(',')) {
    const entry = token.trim();
    if (!entry) continue;

    const descending = entry.startsWith('-');
    const field = descending ? entry.slice(1) : entry;

    if (!allowed.has(field)) {
      throw new ValidationError([
        { field: 'sort', code: 'invalid_sort', message: `Unsupported sort field: ${field}` },
      ]);
    }

    orderBy.push({ [field]: descending ? 'desc' : 'asc' });
  }

  return orderBy.length > 0 ? orderBy : undefined;
}
