import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/prisma.js';
import { closeRateLimitStore } from './config/rate-limit-store.js';
import { startEmailWorker, stopEmailWorker } from './modules/email/email.worker.js';

const app = createApp();

async function bootstrap() {
  if (env.DATABASE_URL) {
    try {
      await connectDatabase();
    } catch (err) {
      logger.error({ err }, 'database_connection_failed');
      // Do not crash: liveness stays up so orchestrators can observe the
      // failure via /api/v1/health/ready. Fail fast only in production.
      if (env.isProduction) {
        process.exit(1);
      }
    }
  } else {
    logger.warn('database_url_missing — starting without database connectivity');
  }

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'server_started');
    startEmailWorker();
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutdown_requested');

    const forceTimer = setTimeout(() => {
      logger.error('forced_shutdown_timeout');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.close(async () => {
      stopEmailWorker();
      await disconnectDatabase();
      await closeRateLimitStore();
      logger.info('server_closed');
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'unhandled_rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught_exception');
    shutdown('uncaughtException');
  });
}

bootstrap();
