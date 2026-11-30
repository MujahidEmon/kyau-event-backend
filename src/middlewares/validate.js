import { ValidationError } from '../utils/app-error.js';

// Convert a ZodError into the API's `errors[]` shape: { field, code, message }.
export function formatZodError(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Request validation middleware.
 *
 * Attaches parsed results to `req.validated` (and mirrors `body`/`params`
 * back onto the request for convenience).
 *
 * IMPORTANT: Express 5 defines `req.query` as a getter without a setter, so
 * it must never be reassigned. Read validated query input from
 * `req.validated.query` in handlers.
 *
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 */
export function validate(schemas) {
  const keys = ['body', 'query', 'params'].filter((key) => schemas[key]);

  return function validateRequest(req, _res, next) {
    const validated = {};
    const issues = [];

    for (const key of keys) {
      const result = schemas[key].safeParse(req[key]);
      if (result.success) {
        validated[key] = result.data;
      } else {
        issues.push(...formatZodError(result.error));
      }
    }

    if (issues.length > 0) {
      return next(new ValidationError(issues));
    }

    req.validated = { ...req.validated, ...validated };

    if (validated.body) req.body = validated.body;
    if (validated.params) req.params = validated.params;

    return next();
  };
}
