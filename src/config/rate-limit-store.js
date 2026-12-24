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
const CONNECT_TIMEOUT_MS = 5000;

/**
 * Connect to Redis. Must finish BEFORE the app module is imported: limiters pick
 * their store when they are created, and a store needs a live connection.
 */
export async function connectRateLimitStore() {
  if (!env.REDIS_URL) {
    logger.info('rate_limit_store=memory (no REDIS_URL configured)');
    return;
  }

  client = createClient({ url: env.REDIS_URL });

  client.on('error', (err) => logger.error({ err }, 'redis_rate_limit_client_error'));
  client.on('connect', () => logger.info('redis_rate_limit_connected'));

  let timer;
  try {
    await Promise.race([
      client.connect(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Redis connection timed out')), CONNECT_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    logger.error({ err }, 'redis_rate_limit_connect_failed');
    logger.warn('rate_limit_store=memory (Redis unavailable, falling back)');
    const failed = client;
    client = null;
    await failed.disconnect().catch(() => {});
    return;
  } finally {
    clearTimeout(timer);
  }

  storeFactory = (prefix) =>
    new RedisStore({
      // Namespace keys so the login/refresh/password limiters never collide.
      prefix: `${prefix}:`,
      sendCommand: (...args) => client.sendCommand(args),
    });
}

/**
 * Build a store for a named limiter, or `undefined` to use the in-memory store.
 *
 * @param {string} prefix unique namespace per limiter
 */
export function getRateLimitStore(prefix) {
  if (!storeFactory || !client?.isReady) return undefined;
  return storeFactory(prefix);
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
