/**
 * Create or update the initial SUPER_ADMIN account for a deployed database.
 *
 * Usage (prefer passing values via the environment, not shell history):
 *   ADMIN_EMAIL=admin@kyau.edu.bd \
 *   ADMIN_PASSWORD='a-long-unique-password' \
 *   ADMIN_FULL_NAME='System Administrator' \
 *   node --env-file=.env scripts/create-super-admin.mjs
 *
 * Idempotent by email. Never logs the password. Refuses weak/default passwords.
 */
import { existsSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD ?? '';
const fullName = (process.env.ADMIN_FULL_NAME ?? '').trim() || 'System Administrator';

const FORBIDDEN_PASSWORDS = new Set([
  'ChangeMe12345',
  'DevPass12345',
  'password',
  'admin12345',
  '12345678',
]);

function fail(message) {
  console.error(`create-super-admin: ${message}`);
  process.exit(1);
}

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail('Set ADMIN_EMAIL to a valid email address.');
}
if (password.length < 12 || password.length > 128) {
  fail('Set ADMIN_PASSWORD to a 12–128 character password.');
}
if (FORBIDDEN_PASSWORDS.has(password)) {
  fail('ADMIN_PASSWORD must not be a known default/demo password.');
}
if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
  fail('ADMIN_PASSWORD must include at least one letter and one number.');
}

const prisma = new PrismaClient();

try {
  const role = await prisma.role.findUnique({ where: { name: 'SUPER_ADMIN' } });
  if (!role) {
    fail('SUPER_ADMIN role is missing. Run `npm run prisma:seed` first.');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  const user = existing
    ? await prisma.$transaction(async (tx) => {
        const updated = await tx.user.update({
          where: { id: existing.id },
          data: {
            fullName,
            passwordHash,
            status: 'ACTIVE',
            tokenVersion: { increment: 1 },
          },
        });
        await tx.refreshToken.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return updated;
      })
    : await prisma.user.create({
        data: {
          fullName,
          email,
          passwordHash,
          status: 'ACTIVE',
        },
      });

  const existingGrant = await prisma.userRole.findFirst({
    where: { userId: user.id, roleId: role.id, departmentId: null },
    select: { id: true },
  });

  if (!existingGrant) {
    await prisma.userRole.create({
      data: { userId: user.id, roleId: role.id, departmentId: null },
    });
  }

  console.log(
    `${existing ? 'Updated' : 'Created'} SUPER_ADMIN account: ${email} (${user.id})`,
  );
} finally {
  await prisma.$disconnect();
}
