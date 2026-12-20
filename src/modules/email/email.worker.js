import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { isEmailConfigured, processOutbox } from './email.service.js';

/**
 * Small in-process outbox worker. The durable outbox + `dedupeKey` unique index
 * are the correctness backstop; this interval only decides when to attempt
 * delivery. It is disabled when no provider is configured and in tests.
 */
let timer = null;
let running = false;

export function startEmailWorker({ intervalMs = 60_000 } = {}) {
  if (timer || !isEmailConfigured() || env.isTest) return null;

  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await processOutbox();
      if (result.processed > 0) logger.info(result, 'email_outbox_processed');
    } catch (err) {
      logger.warn({ err }, 'email_worker_failed');
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

export function stopEmailWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
}
