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
import { success } from './utils/response.js';
import { mountApiDocs } from './docs/swagger.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');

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

  app.use(
    rateLimit({
      windowMs: env.rateLimit.windowMs,
      max: env.rateLimit.max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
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
