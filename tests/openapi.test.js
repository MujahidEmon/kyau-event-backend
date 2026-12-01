import { describe, it, expect } from 'vitest';
import request from 'supertest';

/**
 * OpenAPI drift guard.
 *
 * The spec is only useful if it matches reality. The app records every mounted
 * route in `src/routes/registry.js`; this test compares that authoritative list
 * against the spec in both directions, so a new route without documentation (or
 * a documented route that no longer exists) fails the suite.
 */

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const DOC_PATHS = new Set(['GET /api/v1/openapi.json', 'GET /api/v1/docs']);

let app;

async function load() {
  process.env.JWT_ACCESS_SECRET ||= 'docs-access-secret-0123456789';
  const { createApp } = await import('../src/app.js');
  app = createApp();
}

async function loadSpec() {
  const { openapiSpec } = await import('../src/docs/openapi.js');
  return openapiSpec;
}

function documentedRoutes(spec) {
  const out = new Set();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of Object.keys(item)) {
      if (!HTTP_METHODS.includes(method)) continue;
      out.add(`${method.toUpperCase()} /api/v1${path}`);
    }
  }
  return out;
}

/**
 * Express records paths as `/users/:id`; OpenAPI uses `/users/{id}`. Normalise
 * both sides to the brace form so the comparison is about structure, not syntax.
 */
function toOpenApiForm(route) {
  return route.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

describe('OpenAPI', () => {
  it('serves a valid document at /api/v1/openapi.json', async () => {
    await load();
    const res = await request(app).get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.info.title).toBeTruthy();
    expect(res.body.components.securitySchemes.bearerAuth).toBeTruthy();
  });

  it('every documented route is actually mounted', async () => {
    await load();
    const { listRoutes } = await import('../src/routes/registry.js');
    const spec = await loadSpec();

    const mounted = new Set(listRoutes().map(toOpenApiForm));
    const missing = [...documentedRoutes(spec)].filter((r) => !mounted.has(r));

    expect(missing, `Documented but NOT mounted:\n${missing.join('\n')}`).toEqual([]);
  });

  it('every mounted route is documented', async () => {
    await load();
    const { listRoutes } = await import('../src/routes/registry.js');
    const spec = await loadSpec();

    const documented = documentedRoutes(spec);
    const undocumented = listRoutes()
      .map(toOpenApiForm)
      .filter((r) => !documented.has(r) && !DOC_PATHS.has(r));

    expect(undocumented, `Mounted but NOT documented:\n${undocumented.join('\n')}`).toEqual([]);
  });

  it('records a non-trivial number of routes (sanity)', async () => {
    await load();
    const { listRoutes } = await import('../src/routes/registry.js');
    expect(listRoutes().length).toBeGreaterThan(80);
  });

  it('marks genuinely public endpoints without a security requirement', async () => {
    const spec = await loadSpec();
    const cases = [
      ['/health', 'get'],
      ['/auth/login', 'post'],
      ['/auth/refresh', 'post'],
      ['/event-categories', 'get'],
      ['/events', 'get'],
    ];
    for (const [path, method] of cases) {
      const op = spec.paths[path]?.[method];
      expect(op, `${method.toUpperCase()} ${path}`).toBeTruthy();
      expect(op.security ?? [], `${method.toUpperCase()} ${path}`).toHaveLength(0);
    }
  });

  it('marks authenticated endpoints with bearerAuth', async () => {
    const spec = await loadSpec();
    const cases = [
      ['/users/me', 'get'],
      ['/notifications', 'get'],
      ['/registrations/me', 'get'],
      ['/attendance/me', 'get'],
      ['/event-categories', 'post'],
    ];
    for (const [path, method] of cases) {
      const op = spec.paths[path]?.[method];
      expect(op, `${method.toUpperCase()} ${path}`).toBeTruthy();
      expect(op.security, `${method.toUpperCase()} ${path}`).toContainEqual({ bearerAuth: [] });
    }
  });

  it('documents the 403/404 distinction in the description', async () => {
    const spec = await loadSpec();
    expect(spec.info.description).toContain('403');
    expect(spec.info.description).toContain('404');
  });
});
