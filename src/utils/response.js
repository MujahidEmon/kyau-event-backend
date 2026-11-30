export function success(res, { status = 200, message = 'Request completed successfully', data = null, meta = null } = {}) {
  return res.status(status).json({ success: true, message, data, meta });
}

export function created(res, { message = 'Resource created', data = null, meta = null } = {}) {
  return success(res, { status: 201, message, data, meta });
}

export function noContent(res) {
  return res.status(204).end();
}

export function error(res, { status = 500, message = 'Internal server error', errors = null, code } = {}) {
  const body = { success: false, message };
  if (errors) {
    body.errors = errors;
  }
  if (code) {
    body.code = code;
  }
  return res.status(status).json(body);
}
