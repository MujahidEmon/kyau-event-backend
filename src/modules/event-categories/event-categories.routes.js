import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import { success, created } from '../../utils/response.js';
import {
  listCategoriesQuerySchema,
  createCategorySchema,
  updateCategorySchema,
  categoryIdParamsSchema,
  listCategories,
  createCategory,
  updateCategory,
} from './event-categories.service.js';

export const eventCategoriesRouter = Router();

// CAT-01 — public list
eventCategoriesRouter.get('/', validate({ query: listCategoriesQuerySchema }), async (req, res) => {
  const { data, meta } = await listCategories(req.validated.query);
  return success(res, { message: 'OK', data, meta });
});

// CAT-02 — create (Super Admin; only approved categories accepted)
eventCategoriesRouter.post(
  '/',
  authenticate(),
  policy('category:create', { scope: 'global' }),
  validate({ body: createCategorySchema }),
  async (req, res) => {
    const category = await createCategory(req.validated.body, { actorId: req.auth.userId, ip: req.ip });
    return created(res, { message: 'Category created', data: category });
  },
);

// CAT-03 — update / toggle active
eventCategoriesRouter.patch(
  '/:id',
  authenticate(),
  policy('category:update', { scope: 'global' }),
  validate({ params: categoryIdParamsSchema, body: updateCategorySchema }),
  async (req, res) => {
    const category = await updateCategory(req.validated.params.id, req.validated.body, {
      actorId: req.auth.userId,
      ip: req.ip,
    });
    return success(res, { message: 'Category updated', data: category });
  },
);
