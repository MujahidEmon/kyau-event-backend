export class AppError extends Error {
  constructor(message, { status = 500, code = 'internal_error', details = null, isOperational = true } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isOperational = isOperational;
    Error.captureStackTrace?.(this, AppError);
  }
}

export class ValidationError extends AppError {
  constructor(errors) {
    super('Validation failed', { status: 400, code: 'validation_error', details: errors });
    this.name = 'ValidationError';
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, { status: 401, code: 'unauthenticated' });
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action', code = 'forbidden') {
    super(message, { status: 403, code });
    this.name = 'ForbiddenError';
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, { status: 404, code: 'not_found' });
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Request conflicts with current state', code = 'conflict') {
    super(message, { status: 409, code });
    this.name = 'ConflictError';
  }
}

export class UnprocessableError extends AppError {
  constructor(message = 'Request could not be processed', code = 'unprocessable', details = null) {
    super(message, { status: 422, code, details });
    this.name = 'UnprocessableError';
  }
}

export class FeatureUnavailableError extends AppError {
  constructor(message = 'This feature is not available') {
    super(message, { status: 501, code: 'feature_unavailable' });
    this.name = 'FeatureUnavailableError';
  }
}
