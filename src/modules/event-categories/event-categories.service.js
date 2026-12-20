import { z } from 'zod';
import { paginationQuerySchema } from '../../utils/pagination.js';
import { ConflictError } from '../../utils/app-error.js';
import { getPrisma } from '../../config/prisma.js';
import { buildPaginationMeta, getPagination } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';

// The six approved categories (PROJECT_CONTEXT §2.1). Anything else is banned.
export const APPROVED_CATEGORIES = Object.freeze([
  { name: 'Seminar', slug: 'seminar', displayOrder: 1 },
  { name: 'Workshop', slug: 'workshop', displayOrder: 2 },
  { name: 'Conference', slug: 'conference', displayOrder: 3 },
  { name: 'Training Session', slug: 'training-session', displayOrder: 4 },
  { name: 'Department Tour', slug: 'department-tour', displayOrder: 5 },
  { name: 'Cultural Program', slug: 'cultural-program', displayOrder: 6 },
]);

export const APPROVED_SLUGS = APPROVED_CATEGORIES.map((c) => c.slug);

export const listCategoriesQuerySchema = paginationQuerySchema.extend({
  isActive: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(120).optional(),
});

export const createCategorySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
  })
  .strict()
  .superRefine((data, ctx) => {
    const slug = data.name.toLowerCase().trim().replace(/\s+/g, '-');
    if (!APPROVED_SLUGS.includes(slug)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['name'],
        message: `Only the approved categories may be created: ${APPROVED_CATEGORIES.map((c) => c.name).join(', ')}`,
      });
    }
  });

export const updateCategorySchema = z
  .object({
    isActive: z.boolean().optional(),
    displayOrder: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: 'Provide at least one field to update' });

export const categoryIdParamsSchema = z.object({ id: z.string().uuid() });

export async function listCategories(query) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = {};
  if (query.isActive !== undefined) where.isActive = query.isActive === 'true';
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: 'insensitive' } },
      { slug: { contains: query.q, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await prisma.$transaction([
    prisma.eventCategory.count({ where }),
    prisma.eventCategory.findMany({ where, orderBy: [{ displayOrder: 'asc' }], skip, take }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function createCategory(input, { actorId, ip } = {}) {
  const prisma = getPrisma();
  const slug = input.name.toLowerCase().trim().replace(/\s+/g, '-');
  const approved = APPROVED_CATEGORIES.find((c) => c.slug === slug);
  if (!approved) {
    throw new ConflictError('Category is not one of the approved categories', 'category_not_allowed');
  }
  const existing = await prisma.eventCategory.findUnique({ where: { slug } });
  if (existing) throw new ConflictError('Category already exists', 'category_exists');

  return prisma.$transaction(async (tx) => {
    const category = await tx.eventCategory.create({
      data: { name: approved.name, slug: approved.slug, displayOrder: approved.displayOrder },
    });
    await recordAudit(
      { actorId, action: 'category.create', targetType: 'event_category', targetId: category.id, after: { name: category.name }, ip },
      tx,
    );
    return category;
  });
}

export async function updateCategory(id, input, { actorId, ip } = {}) {
  const prisma = getPrisma();
  const before = await prisma.eventCategory.findUnique({ where: { id } });
  if (!before) throw new ConflictError('Category not found', 'not_found');

  return prisma.$transaction(async (tx) => {
    const category = await tx.eventCategory.update({ where: { id }, data: input });
    await recordAudit(
      { actorId, action: 'category.update', targetType: 'event_category', targetId: id, before, after: category, ip },
      tx,
    );
    return category;
  });
}
