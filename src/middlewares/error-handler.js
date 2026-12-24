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

// Database errors caused by the request, for cases a service does not handle.
const PRISMA_ERRORS = Object.freeze({
  P2002: { status: 409, code: 'conflict', message: 'That record already exists' },
  P2003: { status: 422, code: 'invalid_reference', message: 'A linked record does not exist' },
  P2023: { status: 400, code: 'invalid_id', message: 'Invalid identifier' },
  P2025: { status: 404, code: 'not_found', message: 'Record not found' },
});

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
  } else if (err?.code === 'LIMIT_FILE_SIZE' || err?.code === 'UNSUPPORTED_FILE_TYPE') {
    status = 400;
    code = 'validation_error';
    message = 'Invalid upload';
    details = [
      {
        field: 'file',
        code: err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'unsupported_file_type',
        message:
          err.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 5MB limit'
            : 'Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.',
      },
    ];
  } else if (err?.name === 'MulterError') {
    status = 400;
    code = 'validation_error';
    message = 'Invalid upload';
    details = [{ field: err.field ?? 'file', code: 'invalid_upload', message: err.message }];
  } else if (PRISMA_ERRORS[err?.code]) {
    ({ status, code, message } = PRISMA_ERRORS[err.code]);
  } else if (Array.isArray(err?.validationErrors)) {
    status = 400;
    code = 'validation_error';
    message = 'Validation failed';
    details = err.validationErrors;
  }

  // Client mistakes reported by Express itself (malformed URL, bad charset, ...).
  if (status === 500 && err?.status >= 400 && err.status < 500) {
    status = err.status;
    code = 'bad_request';
    message = 'The request could not be read';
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
