import { Router } from 'express';
import { success } from '../utils/response.js';
import { checkDatabase } from '../config/prisma.js';
import { env } from '../config/env.js';

export const healthRouter = Router();

// Liveness: process is up. Never touches the database.
healthRouter.get('/health', (_req, res) => {
  return success(res, {
    message: 'Service is healthy',
    data: {
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

// Readiness: verifies the database connection. Reports 503 when the DB is
// not configured or unreachable.
healthRouter.get('/health/ready', async (_req, res) => {
  if (!env.DATABASE_URL) {
    return res.status(503).json({
      success: false,
      message: 'Database is not configured',
      code: 'not_ready',
      data: { status: 'not_ready', database: 'unconfigured' },
    });
  }

  try {
    const db = await checkDatabase();
    return success(res, {
      message: 'Service is ready',
      data: { status: 'ready', database: db.status, latencyMs: db.latencyMs },
    });
  } catch {
    return res.status(503).json({
      success: false,
      message: 'Database is unavailable',
      code: 'not_ready',
      data: { status: 'not_ready', database: 'down' },
    });
  }
});
