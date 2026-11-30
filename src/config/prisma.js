import { PrismaClient } from '@prisma/client';
import { env } from './env.js';
import { logger } from './logger.js';

let prisma;

export function getPrisma() {
  if (!prisma) {
    prisma = new PrismaClient({
      log: env.isProduction ? ['error'] : ['warn', 'error'],
    });
  }
  return prisma;
}

export async function connectDatabase() {
  const client = getPrisma();
  await client.$connect();
  logger.info('database_connected');
  return client;
}

export async function disconnectDatabase() {
  if (prisma) {
    await prisma.$disconnect();
    prisma = undefined;
    logger.info('database_disconnected');
  }
}

export async function checkDatabase() {
  const client = getPrisma();
  const startedAt = Date.now();
  await client.$queryRaw`SELECT 1`;
  return { status: 'up', latencyMs: Date.now() - startedAt };
}
