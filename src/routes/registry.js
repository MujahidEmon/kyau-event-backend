/**
 * Route inventory.
 *
 * Express 5 stores mount paths inside compiled regexps, which makes walking the
 * router stack to recover "METHOD /full/path" unreliable. Instead, the routers
 * register themselves here as they are mounted, and the OpenAPI drift test
 * compares this list against the spec.
 *
 * Keeping this in production code (not a test helper) means the API surface can
 * also be reported at runtime and used by the docs build.
 */

/** @type {Set<string>} "METHOD /api/v1/path" */
const routes = new Set();

function patternToPath(pattern) {
  // Convert an Express-style path with :params into an OpenAPI template.
  return pattern.replace(/\/$/, '') || '';
}

/**
 * Record the routes of a router mounted at `basePath`.
 *
 * @param {import('express').Router} router
 * @param {string} basePath e.g. '/api/v1' or '/api/v1/events'
 */
export function registerRoutes(router, basePath) {
  const stack = router?.stack ?? [];
  for (const layer of stack) {
    if (layer.route) {
      const routePath = patternToPath(layer.route.path);
      for (const method of Object.keys(layer.route.methods)) {
        if (method === '_all') continue;
        routes.add(`${method.toUpperCase()} ${joinPaths(basePath, routePath)}`);
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      // A nested router: recover its mount prefix from the layer.
      const prefix = mountPrefix(layer);
      if (prefix !== null) {
        registerRoutes(layer.handle, joinPaths(basePath, prefix));
      }
    }
  }
}

function mountPrefix(layer) {
  // Express 5 exposes the original mount path on `layer.path` for router layers.
  if (typeof layer.path === 'string') return layer.path.replace(/\/$/, '');
  return null;
}

function joinPaths(a, b) {
  const left = a.replace(/\/$/, '');
  const right = b.startsWith('/') ? b : `/${b}`;
  return `${left}${right}`.replace(/\/$/, '') || '/';
}

/** All registered routes, sorted. */
export function listRoutes() {
  return [...routes].sort();
}

/** Test/maintenance hook. */
export function _resetRoutes() {
  routes.clear();
}
