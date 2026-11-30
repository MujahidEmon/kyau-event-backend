import { describe, it, expect } from 'vitest';
import {
  getPagination,
  buildPaginationMeta,
  buildOrderBy,
  paginationQuerySchema,
  PAGINATION,
} from '../src/utils/pagination.js';
import { ValidationError } from '../src/utils/app-error.js';

describe('getPagination', () => {
  it('uses defaults when params are absent', () => {
    const result = getPagination({});
    expect(result).toEqual({ page: 1, limit: PAGINATION.DEFAULT_LIMIT, skip: 0, take: PAGINATION.DEFAULT_LIMIT });
  });

  it('computes skip/take from page and limit', () => {
    const result = getPagination({ page: '3', limit: '10' });
    expect(result).toEqual({ page: 3, limit: 10, skip: 20, take: 10 });
  });

  it('clamps limit to the maximum', () => {
    const result = getPagination({ page: 1, limit: 1000 });
    expect(result.limit).toBe(PAGINATION.MAX_LIMIT);
  });

  it('falls back safely on non-numeric input', () => {
    const result = getPagination({ page: 'abc', limit: '-5' });
    expect(result.page).toBe(1);
    expect(result.limit).toBe(PAGINATION.DEFAULT_LIMIT);
  });
});

describe('buildPaginationMeta', () => {
  it('computes totalPages', () => {
    expect(buildPaginationMeta({ page: 1, limit: 20, total: 137 })).toEqual({
      page: 1,
      limit: 20,
      total: 137,
      totalPages: 7,
    });
  });

  it('handles zero totals', () => {
    expect(buildPaginationMeta({ page: 1, limit: 20, total: 0 }).totalPages).toBe(0);
  });
});

describe('buildOrderBy', () => {
  const allowed = ['startAt', 'createdAt', 'title'];

  it('returns undefined when no sort is given', () => {
    expect(buildOrderBy(undefined, allowed)).toBeUndefined();
    expect(buildOrderBy('', allowed)).toBeUndefined();
  });

  it('parses ascending and descending fields', () => {
    expect(buildOrderBy('startAt', allowed)).toEqual([{ startAt: 'asc' }]);
    expect(buildOrderBy('-createdAt,title', allowed)).toEqual([
      { createdAt: 'desc' },
      { title: 'asc' },
    ]);
  });

  it('rejects fields outside the allow-list', () => {
    expect(() => buildOrderBy('password', allowed)).toThrow(ValidationError);
  });

  it('uses the default sort when provided', () => {
    expect(buildOrderBy(undefined, allowed, { defaultSort: '-startAt' })).toEqual([
      { startAt: 'desc' },
    ]);
  });
});

describe('paginationQuerySchema', () => {
  it('coerces and applies defaults while preserving extra filters', () => {
    const parsed = paginationQuerySchema.parse({ page: '2', limit: '5', status: 'PUBLISHED' });
    expect(parsed).toMatchObject({ page: 2, limit: 5, status: 'PUBLISHED' });
  });

  it('rejects limit above the cap', () => {
    expect(() => paginationQuerySchema.parse({ limit: '500' })).toThrow();
  });
});
