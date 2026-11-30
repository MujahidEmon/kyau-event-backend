import { randomUUID } from 'node:crypto';

const INCOMING_HEADER = 'x-request-id';
// Accept only conservative, header-safe characters to avoid header injection.
const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Assigns a request id to `req.id`, echoes it in the response header, and
 * trusts an inbound `X-Request-Id` only when it is well-formed.
 */
export function requestId({ responseHeader = 'X-Request-Id' } = {}) {
  return function attachRequestId(req, res, next) {
    const incoming = req.get(INCOMING_HEADER);
    req.id = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader(responseHeader, req.id);
    next();
  };
}
