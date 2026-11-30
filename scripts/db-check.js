// Verifies PostgreSQL connectivity and reports basic schema presence.
// Usage: npm run db:check  (reads .env)
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const startedAt = Date.now();
  const [{ version }] = await prisma.$queryRaw`SELECT version()`;
  const latencyMs = Date.now() - startedAt;

  const [{ count: roleCount }] =
    await prisma.$queryRaw`SELECT count(*)::int AS count FROM roles`;
  const [{ count: categoryCount }] =
    await prisma.$queryRaw`SELECT count(*)::int AS count FROM event_categories`;

  console.log('Database connection OK');
  console.log(`  ${version}`);
  console.log(`  latency: ${latencyMs}ms`);
  console.log(`  roles: ${roleCount}`);
  console.log(`  categories: ${categoryCount}`);
}

main()
  .catch((err) => {
    console.error('Database check failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
