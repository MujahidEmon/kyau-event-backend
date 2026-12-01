import { createClient } from 'redis';
import { RedisStore } from 'rate-limit-redis';
import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Shared rate-limit store.
 *
 * express-rate-limit defaults to an in-memory store, which is per-process: run
 * N instances behind a load balancer and an attacker gets N× the allowance.
 * Setting REDIS_URL makes the counters shared and aggregate correctly.
 *
 * A single-instance deployment needs no Redis; leave REDIS_URL unset and the
 * in-memory store is used.
 */

let client = null;
let storeFactory = null;
let initialised = false;

function init() {
  if (initialised) return;
  initialised = true;

  if (!env.REDIS_URL) {
    logger.info('rate_limit_store=memory (no REDIS_URL configured)');
    return;
  }

  client = createClient({ url: env.REDIS_URL });

  client.on('error', (err) => logger.error({ err }, 'redis_rate_limit_client_error'));
  client.on('connect', () => logger.info('redis_rate_limit_connected'));

  // Connect in the background; the limiter falls back until it is ready.
  client.connect().catch((err) => {
    logger.error({ err }, 'redis_rate_limit_connect_failed');
    logger.warn('rate_limit_store=memory (Redis unavailable, falling back)');
    client = null;
    storeFactory = null;
  });

  storeFactory = () =>
    new RedisStore({
      // A unique prefix per limiter is supplied by the caller via `prefix`.
      sendCommand: (...args) => client.sendCommand(args),
    });
}

/**
 * Build a store for a named limiter, or `undefined` to use the in-memory store.
 *
 * @param {string} prefix unique namespace per limiter
 */
export function getRateLimitStore(prefix) {
  init();
  if (!storeFactory || !client?.isReady) return undefined;
  const base = storeFactory();
  // Namespace keys so the login/refresh/password limiters never collide.
  base.prefix = `${prefix}:`;
  return base;
}

/** Close the Redis connection during graceful shutdown. */
export async function closeRateLimitStore() {
  if (client) {
    try {
      await client.quit();
    } catch {
      // Already closed / never connected.
    }
    client = null;
  }
}

export function isSharedStoreConfigured() {
  return Boolean(env.REDIS_URL);
}
