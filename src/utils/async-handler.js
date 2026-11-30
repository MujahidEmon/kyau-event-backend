/**
 * Wraps an async route handler so rejections reach Express' error handler.
 *
 * Express 5 already forwards rejected promises from async handlers natively,
 * so this is optional. It remains useful for keeping intent explicit and for
 * wrapping non-async callbacks / third-party handlers.
 */
export function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
