/**
 * Create the real accounts (admins, CSE faculty, CSE students) on a database.
 * Run once after hosting, following `prisma:deploy` and `prisma:seed`.
 *
 *   npm run seed:people              shows what would be created, writes nothing
 *   npm run seed:people -- --apply   creates the accounts
 *
 * The target is DATABASE_URL (from the environment, otherwise `.env`).
 *
 * People come from prisma/seed-data/people.json. Every new account gets its own
 * random password, saved in prisma/seed-data/passwords-<time>.csv. That folder
 * is git-ignored: it holds personal data and passwords, so never commit it.
 *
 * Safe to rerun: an account that already exists is never changed.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { generateOpaqueToken } from '../src/utils/crypto.js';
import { hashPassword } from '../src/utils/password.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const DATA_DIR = new URL('../prisma/seed-data/', import.meta.url);
const people = JSON.parse(readFileSync(new URL('people.json', DATA_DIR), 'utf8'));
const apply = process.argv.includes('--apply');

/** Starts with a letter, so Excel never reads it as a formula or number. */
function newPassword() {
  let password;
  do password = generateOpaqueToken(9);
  while (!/^[A-Za-z].*[0-9]/.test(password));
  return password;
}

function assertUnique(field) {
  const seen = new Set();
  for (const person of people) {
    const value = person[field]?.toLowerCase();
    if (!value) continue;
    if (seen.has(value)) throw new Error(`people.json: ${field} ${value} is listed twice`);
    seen.add(value);
  }
}

const prisma = new PrismaClient();

async function main() {
  const target = new URL(process.env.DATABASE_URL);
  console.log(`Database: ${target.hostname}${target.pathname}`);
  ['email', 'studentId', 'employeeId'].forEach(assertUnique);

  const roles = new Map((await prisma.role.findMany()).map((role) => [role.name, role]));
  const departments = new Map(
    (await prisma.department.findMany()).map((department) => [department.code, department.id]),
  );
  for (const person of people) {
    if (!roles.has(person.role) || !departments.has(person.department)) {
      throw new Error('Roles or departments are missing. Run `npm run prisma:seed` first.');
    }
  }

  const values = (field) => people.map((person) => person[field]).filter(Boolean);
  const existing = await prisma.user.findMany({
    where: {
      OR: [
        { email: { in: values('email') } },
        { studentId: { in: values('studentId') } },
        { employeeId: { in: values('employeeId') } },
      ],
    },
    select: { email: true, studentId: true, employeeId: true },
  });

  const toCreate = [];
  let alreadyThere = 0;
  for (const person of people) {
    if (existing.some((user) => user.email.toLowerCase() === person.email)) {
      alreadyThere += 1;
      continue;
    }
    const holder = existing.find(
      (user) =>
        (person.studentId && user.studentId === person.studentId) ||
        (person.employeeId && user.employeeId === person.employeeId),
    );
    if (holder) {
      console.warn(`  Skipped ${person.email}: its ID already belongs to ${holder.email}`);
      continue;
    }
    toCreate.push(person);
  }

  const counts = {};
  for (const { role } of toCreate) counts[role] = (counts[role] ?? 0) + 1;
  console.log(`Already there (not changed): ${alreadyThere}`);
  console.log(`To create: ${toCreate.length}`, counts);
  if (toCreate.length === 0) return;
  if (!apply) {
    console.log('Nothing was written. Add -- --apply to create these accounts.');
    return;
  }

  console.log('Creating accounts, this takes a little while...');
  const accounts = [];
  for (const person of toCreate) {
    const password = newPassword();
    accounts.push({ ...person, id: randomUUID(), password, hash: await hashPassword(password) });
  }

  // Saved before the accounts exist: a password that is lost cannot be recovered.
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const file = new URL(`passwords-${stamp}.csv`, DATA_DIR);
  const lines = accounts.map((a) =>
    [a.role, a.fullName, a.email, a.password].map((cell) => `"${cell.replace(/"/g, '""')}"`).join(','),
  );
  writeFileSync(file, `Role,Name,Email,Password\r\n${lines.join('\r\n')}\r\n`, { flag: 'wx' });

  try {
    await prisma.$transaction([
      prisma.user.createMany({
        data: accounts.map((a) => ({
          id: a.id,
          fullName: a.fullName,
          email: a.email,
          studentId: a.studentId,
          employeeId: a.employeeId,
          phone: a.phone,
          passwordHash: a.hash,
          status: 'ACTIVE',
          departmentId: departments.get(a.department),
        })),
      }),
      prisma.userRole.createMany({
        data: accounts.map((a) => ({
          userId: a.id,
          roleId: roles.get(a.role).id,
          departmentId:
            roles.get(a.role).scopeType === 'DEPARTMENT' ? departments.get(a.department) : null,
        })),
      }),
    ]);
  } catch (error) {
    // Keep the file if the accounts did get saved (e.g. the connection dropped late).
    const saved = await prisma.user.count({ where: { id: accounts[0].id } }).catch(() => 1);
    if (saved === 0) rmSync(file);
    throw error;
  }
  console.log(`Created ${accounts.length} accounts. Passwords: ${fileURLToPath(file)}`);
}

main()
  .catch((error) => {
    console.error('seed-people failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
