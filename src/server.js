import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/prisma.js';
import { closeRateLimitStore, connectRateLimitStore } from './config/rate-limit-store.js';
import { startEmailWorker, stopEmailWorker } from './modules/email/email.worker.js';
import { startReminderWorker, stopReminderWorker } from './modules/notifications/event-notices.service.js';

// Connect the shared rate-limit store first: limiters choose their store when the
// app module loads, so `app.js` is imported only after the connection attempt.
await connectRateLimitStore();
const { createApp } = await import('./app.js');
const app = createApp();

function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port);
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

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

  const portCandidates = [...new Set([env.PORT, env.PORT_FALLBACK])];
  let server = null;
  for (const port of portCandidates) {
    try {
      server = await listenOnPort(port);
      logger.info({ port: server.address().port, env: env.NODE_ENV }, 'server_started');
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      logger.warn({ port }, 'port_in_use');
    }
  }
  if (!server) {
    logger.error({ ports: portCandidates }, 'no_available_port');
    process.exit(1);
  }
  startEmailWorker();
  startReminderWorker();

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
      stopReminderWorker();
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
