/**
 * Development fixtures: one department and one account per **system role**.
 *
 * The system roles are SUPER_ADMIN, HOD (department-scoped DEPT_ADMIN),
 * FACULTY, FACULTY_STAFF and STUDENT. Committee/volunteer/scanner duties are
 * event assignments, not login roles, so they are not seeded here.
 *
 * Idempotent (upsert by email / department code). Refuses to run against a
 * database whose DATABASE_URL is not local, so it can never touch a shared or
 * production database.
 *
 * Usage, from the backend root:
 *   node --env-file=.env scripts/seed-dev-users.mjs
 *
 * The same accounts are listed on the web app's login screen in development.
 */
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const SHARED_PASSWORD = 'DevPass12345';
const ADMIN_PASSWORD = 'ChangeMe12345';

const databaseUrl = process.env.DATABASE_URL ?? '';
let databaseHost = '';
try {
  databaseHost = new URL(databaseUrl).hostname;
} catch {
  databaseHost = '';
}

if (!['localhost', '127.0.0.1', '::1'].includes(databaseHost)) {
  console.error(
    `Refusing to seed dev fixtures: DATABASE_URL host is "${databaseHost || 'unset'}", not local.`,
  );
  process.exit(1);
}

const ACCOUNTS = [
  {
    role: 'SUPER_ADMIN',
    label: 'SUPER_ADMIN',
    fullName: 'System Admin',
    email: 'admin@kyau.edu.bd',
    password: ADMIN_PASSWORD,
  },
  {
    // HOD is the department-scoped DEPT_ADMIN designation.
    role: 'DEPT_ADMIN',
    label: 'HOD',
    fullName: 'CSE Head of Department',
    email: 'hod@kyau.edu.bd',
    employeeId: 'CSE-HOD-001',
    password: SHARED_PASSWORD,
  },
  {
    role: 'FACULTY',
    label: 'FACULTY',
    fullName: 'CSE Faculty',
    email: 'faculty@kyau.edu.bd',
    employeeId: 'CSE-FAC-001',
    password: SHARED_PASSWORD,
  },
  {
    role: 'FACULTY_STAFF',
    label: 'FACULTY_STAFF',
    fullName: 'CSE Faculty Staff',
    email: 'facultystaff@kyau.edu.bd',
    employeeId: 'CSE-STF-001',
    password: SHARED_PASSWORD,
  },
  {
    role: 'STUDENT',
    label: 'STUDENT',
    fullName: 'Dev Student',
    email: 'student@kyau.edu.bd',
    studentId: 'DEV-2021001',
    password: SHARED_PASSWORD,
  },
];

// Legacy dev fixtures from the previous role vocabulary. Deactivated (not
// deleted) so they can no longer be used to sign in.
const RETIRED_EMAILS = [
  'deptadmin@kyau.edu.bd',
  'organizer@kyau.edu.bd',
  'committee@kyau.edu.bd',
  'volunteer@kyau.edu.bd',
];

const prisma = new PrismaClient();

try {
  const department = await prisma.department.upsert({
    where: { code: 'CSE' },
    update: {},
    create: { name: 'Bachelor of Computer Science & Engineering', code: 'CSE' },
  });

  const roles = Object.fromEntries(
    (await prisma.role.findMany({ select: { id: true, name: true, scopeType: true } })).map((role) => [
      role.name,
      role,
    ]),
  );

  const passwordHashes = new Map();
  for (const password of [SHARED_PASSWORD, ADMIN_PASSWORD]) {
    passwordHashes.set(password, await bcrypt.hash(password, 12));
  }

  for (const account of ACCOUNTS) {
    const role = roles[account.role];
    if (!role) throw new Error(`Role ${account.role} is missing. Run: npm run prisma:seed`);

    const user = await prisma.user.upsert({
      where: { email: account.email },
      update: {
        status: 'ACTIVE',
        fullName: account.fullName,
        departmentId: department.id,
      },
      create: {
        fullName: account.fullName,
        email: account.email,
        studentId: account.studentId,
        employeeId: account.employeeId,
        passwordHash: passwordHashes.get(account.password),
        status: 'ACTIVE',
        departmentId: department.id,
      },
    });

    const grantDepartmentId = role.scopeType === 'DEPARTMENT' ? department.id : null;
    const existingGrant = await prisma.userRole.findFirst({
      where: { userId: user.id, roleId: role.id, departmentId: grantDepartmentId },
    });
    if (!existingGrant) {
      await prisma.userRole.create({
        data: { userId: user.id, roleId: role.id, departmentId: grantDepartmentId },
      });
    }
  }

  // Retire old-role logins so the dev panel cannot authenticate as them.
  const retired = await prisma.user.updateMany({
    where: { email: { in: RETIRED_EMAILS } },
    data: { status: 'INACTIVE', tokenVersion: { increment: 1 } },
  });

  console.log(`Dev fixtures ready in ${databaseHost}/${new URL(databaseUrl).pathname.slice(1)}:`);
  for (const account of ACCOUNTS) {
    console.log(`  ${account.label.padEnd(15)} ${account.email.padEnd(26)} ${account.password}`);
  }
  console.log(`  Student ID login: ${ACCOUNTS.at(-1).studentId}`);
  if (retired.count > 0) {
    console.log(`  Deactivated ${retired.count} legacy dev account(s): ${RETIRED_EMAILS.join(', ')}`);
  }
} finally {
  await prisma.$disconnect();
}
