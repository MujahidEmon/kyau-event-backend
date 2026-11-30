import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/app-error.js';

export function notFoundHandler(req, _res, next) {
  const err = new AppError(`Route not found: ${req.method} ${req.originalUrl}`, {
    status: 404,
    code: 'not_found',
  });
  next(err);
}

export function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = 'internal_error';
  let message = 'Internal server error';
  let details = null;

  if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    code = 'invalid_json';
    message = 'Malformed JSON body';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    code = 'payload_too_large';
    message = 'Request body is too large';
  }

  const logLevel = status >= 500 ? 'error' : 'warn';
  logger[logLevel](
    { err, status, code, requestId: req.id, method: req.method, url: req.originalUrl },
    'request_failed',
  );

  const body = { success: false, message, code };
  if (details) {
    body.errors = details;
  }
  // Stack traces are logged for every error but only echoed to the client in
  // local development — never in test, staging, or production.
  if (env.NODE_ENV === 'development' && err?.stack) {
    body.stack = err.stack;
  }

  return res.status(status).json(body);
}
