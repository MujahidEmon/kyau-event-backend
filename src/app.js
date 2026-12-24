import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';

import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { apiRouter } from './routes/index.js';
import { notFoundHandler, errorHandler } from './middlewares/error-handler.js';
import { requestId } from './middlewares/request-id.js';
import { getRateLimitStore } from './config/rate-limit-store.js';
import { verifyAccessToken } from './modules/auth/token.service.js';
import { success } from './utils/response.js';
import { mountApiDocs } from './docs/swagger.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  // Without this, every request behind the host's proxy appears to come from the
  // proxy's address, so all users share one rate-limit bucket and audit logs
  // record the wrong IP.
  app.set('trust proxy', env.trustProxy);

  app.use(helmet());

  // SEC-2 (security audit): a reflect-all origin (`*`) must never be combined
  // with credentials — that lets any site call the API from a user's browser.
  // Authentication is Bearer-token based, so credentials are only meaningful for
  // an explicit origin allow-list.
  const reflectAll = env.corsOrigins === '*';
  app.use(
    cors({
      origin: reflectAll ? true : env.corsOrigins,
      credentials: !reflectAll,
    }),
  );

  // Request id must be assigned before logging so every log line can carry it.
  app.use(requestId());

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      autoLogging: !env.isTest,
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: '[REDACTED]',
      },
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Health/readiness probes and the API docs must never consume the global
  // budget. In development, keep a much higher ceiling so the dashboard's
  // polling cannot lock the local client out (tests use their own limiters).
  const isProbeOrDocs = (req) =>
    req.path === '/api/v1/health' ||
    req.path === '/api/v1/health/ready' ||
    req.path === '/api/v1/openapi.json' ||
    req.path.startsWith('/api/v1/docs');

  // A student dashboard or mobile client makes multiple API calls per screen.
  // A 100/15min global budget exhausts after a few navigations. Keep a sane
  // floor, and key signed-in traffic per user so people behind the same campus
  // NAT do not share one bucket. Only a token with a valid signature counts;
  // otherwise made-up tokens would each get a fresh allowance.
  const globalKeyGenerator = (req) => {
    const header = req.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      try {
        return `user:${verifyAccessToken(header.slice(7)).sub}`;
      } catch {
        return req.ip;
      }
    }
    return req.ip;
  };

  app.use(
    rateLimit({
      windowMs: env.rateLimit.windowMs,
      max: env.isProduction ? Math.max(env.rateLimit.max, 2000) : Math.max(env.rateLimit.max, 5000),
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: globalKeyGenerator,
      store: getRateLimitStore('rl:global'),
      passOnStoreError: true,
      skip: isProbeOrDocs,
      handler: (req, res) => {
        res.status(429).json({
          success: false,
          message: 'Too many requests, please try again later',
          code: 'rate_limited',
        });
      },
    }),
  );

  app.get('/', (_req, res) =>
    success(res, {
      message: 'KYAU Event API',
      data: { name: 'kyau-event-backend', docs: '/api/v1/docs' },
    }),
  );

  app.use('/api/v1', apiRouter);

  // OpenAPI document + Swagger UI (UI disabled in production unless enabled).
  mountApiDocs(app);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
