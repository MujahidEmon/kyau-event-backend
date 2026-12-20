/**
 * Development fixtures: one department and one account per **system role**.
 *
 * The system roles are SUPER_ADMIN, ADMIN, HOD (department-scoped DEPT_ADMIN),
 * FACULTY and STUDENT. Committee/volunteer/scanner duties are event assignments,
 * not login roles, so they are not seeded here.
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

const DEPARTMENT_NAMES = {
  CSE: 'Bachelor of Computer Science & Engineering',
  ENG: 'Bachelor of Arts (Hons.) in English',
  BBA: 'Bachelor of Business Administration',
  PHR: 'Bachelor of Pharmacy',
  BBT: 'Bachelor of Science in Biochemistry & Biotechnology',
  MIC: 'Bachelor of Science in Microbiology',
  EEE: 'Bachelor of Science in Electrical & Electronics Engineering',
  LAW: 'Bachelor of Laws',
  MTE: 'Bachelor of Science in Mechatronics Engineering',
  ICT: 'Bachelor of Science in Information & Communication Technology',
};

const ACCOUNTS = [
  {
    role: 'SUPER_ADMIN',
    label: 'SUPER_ADMIN',
    fullName: 'System Admin',
    email: 'admin@kyau.edu.bd',
    password: ADMIN_PASSWORD,
    departmentCode: 'CSE',
  },
  {
    role: 'ADMIN',
    label: 'ADMIN',
    fullName: 'University Admin',
    email: 'universityadmin@kyau.edu.bd',
    employeeId: 'KYAU-ADM-001',
    password: SHARED_PASSWORD,
    departmentCode: 'CSE',
  },
  {
    // HOD is the department-scoped DEPT_ADMIN designation.
    role: 'DEPT_ADMIN',
    label: 'HOD',
    fullName: 'CSE Head of Department',
    email: 'hod@kyau.edu.bd',
    employeeId: 'CSE-HOD-001',
    password: SHARED_PASSWORD,
    departmentCode: 'CSE',
  },
  {
    role: 'FACULTY',
    label: 'FACULTY',
    fullName: 'CSE Faculty',
    email: 'faculty@kyau.edu.bd',
    employeeId: 'CSE-FAC-001',
    password: SHARED_PASSWORD,
    departmentCode: 'CSE',
  },
  {
    role: 'STUDENT',
    label: 'STUDENT',
    fullName: 'Dev Student',
    email: 'student@kyau.edu.bd',
    studentId: 'DEV-2021001',
    password: SHARED_PASSWORD,
    departmentCode: 'CSE',
  },

  // Extra faculty — one per remaining department plus a second CSE faculty.
  { role: 'FACULTY', fullName: 'Dr. Kamrul Hasan', email: 'faculty.cse2@kyau.edu.bd', employeeId: 'CSE-FAC-002', password: SHARED_PASSWORD, departmentCode: 'CSE' },
  { role: 'FACULTY', fullName: 'Dr. Shahida Begum', email: 'faculty.eng@kyau.edu.bd', employeeId: 'ENG-FAC-001', password: SHARED_PASSWORD, departmentCode: 'ENG' },
  { role: 'FACULTY', fullName: 'Dr. Rezaul Karim', email: 'faculty.bba@kyau.edu.bd', employeeId: 'BBA-FAC-001', password: SHARED_PASSWORD, departmentCode: 'BBA' },
  { role: 'FACULTY', fullName: 'Dr. Nazneen Akter', email: 'faculty.phr@kyau.edu.bd', employeeId: 'PHR-FAC-001', password: SHARED_PASSWORD, departmentCode: 'PHR' },
  { role: 'FACULTY', fullName: 'Dr. Mizanur Rahman', email: 'faculty.bbt@kyau.edu.bd', employeeId: 'BBT-FAC-001', password: SHARED_PASSWORD, departmentCode: 'BBT' },
  { role: 'FACULTY', fullName: 'Dr. Sharmin Sultana', email: 'faculty.mic@kyau.edu.bd', employeeId: 'MIC-FAC-001', password: SHARED_PASSWORD, departmentCode: 'MIC' },
  { role: 'FACULTY', fullName: 'Dr. Abdur Rahim', email: 'faculty.eee@kyau.edu.bd', employeeId: 'EEE-FAC-001', password: SHARED_PASSWORD, departmentCode: 'EEE' },
  { role: 'FACULTY', fullName: 'Dr. Ayesha Siddiqua', email: 'faculty.law@kyau.edu.bd', employeeId: 'LAW-FAC-001', password: SHARED_PASSWORD, departmentCode: 'LAW' },
  { role: 'FACULTY', fullName: 'Dr. Tariqul Islam', email: 'faculty.mte@kyau.edu.bd', employeeId: 'MTE-FAC-001', password: SHARED_PASSWORD, departmentCode: 'MTE' },
  { role: 'FACULTY', fullName: 'Dr. Mosharraf Hossain', email: 'faculty.ict@kyau.edu.bd', employeeId: 'ICT-FAC-001', password: SHARED_PASSWORD, departmentCode: 'ICT' },

  // Extra students across all departments.
  { role: 'STUDENT', fullName: 'Tanvir Ahmed', email: 'student1@kyau.edu.bd', studentId: 'DEV-2022001', password: SHARED_PASSWORD, departmentCode: 'CSE' },
  { role: 'STUDENT', fullName: 'Nusrat Jahan', email: 'student2@kyau.edu.bd', studentId: 'DEV-2022002', password: SHARED_PASSWORD, departmentCode: 'CSE' },
  { role: 'STUDENT', fullName: 'Sadia Islam', email: 'student3@kyau.edu.bd', studentId: 'DEV-2022003', password: SHARED_PASSWORD, departmentCode: 'CSE' },
  { role: 'STUDENT', fullName: 'Rafiul Hasan', email: 'student4@kyau.edu.bd', studentId: 'DEV-2022004', password: SHARED_PASSWORD, departmentCode: 'ENG' },
  { role: 'STUDENT', fullName: 'Maliha Rahman', email: 'student5@kyau.edu.bd', studentId: 'DEV-2022005', password: SHARED_PASSWORD, departmentCode: 'ENG' },
  { role: 'STUDENT', fullName: 'Asif Mahmud', email: 'student6@kyau.edu.bd', studentId: 'DEV-2022006', password: SHARED_PASSWORD, departmentCode: 'BBA' },
  { role: 'STUDENT', fullName: 'Sumaiya Akter', email: 'student7@kyau.edu.bd', studentId: 'DEV-2022007', password: SHARED_PASSWORD, departmentCode: 'BBA' },
  { role: 'STUDENT', fullName: 'Mehedi Hasan', email: 'student8@kyau.edu.bd', studentId: 'DEV-2022008', password: SHARED_PASSWORD, departmentCode: 'PHR' },
  { role: 'STUDENT', fullName: 'Farzana Yasmin', email: 'student9@kyau.edu.bd', studentId: 'DEV-2022009', password: SHARED_PASSWORD, departmentCode: 'PHR' },
  { role: 'STUDENT', fullName: 'Arif Chowdhury', email: 'student10@kyau.edu.bd', studentId: 'DEV-2022010', password: SHARED_PASSWORD, departmentCode: 'BBT' },
  { role: 'STUDENT', fullName: 'Rima Das', email: 'student11@kyau.edu.bd', studentId: 'DEV-2022011', password: SHARED_PASSWORD, departmentCode: 'MIC' },
  { role: 'STUDENT', fullName: 'Imran Kabir', email: 'student12@kyau.edu.bd', studentId: 'DEV-2022012', password: SHARED_PASSWORD, departmentCode: 'EEE' },
  { role: 'STUDENT', fullName: 'Sourav Roy', email: 'student13@kyau.edu.bd', studentId: 'DEV-2022013', password: SHARED_PASSWORD, departmentCode: 'EEE' },
  { role: 'STUDENT', fullName: 'Tahsin Al Amin', email: 'student14@kyau.edu.bd', studentId: 'DEV-2022014', password: SHARED_PASSWORD, departmentCode: 'LAW' },
  { role: 'STUDENT', fullName: 'Zarin Tasnim', email: 'student15@kyau.edu.bd', studentId: 'DEV-2022015', password: SHARED_PASSWORD, departmentCode: 'LAW' },
  { role: 'STUDENT', fullName: 'Fahim Shahriar', email: 'student16@kyau.edu.bd', studentId: 'DEV-2022016', password: SHARED_PASSWORD, departmentCode: 'MTE' },
  { role: 'STUDENT', fullName: 'Anika Tabassum', email: 'student17@kyau.edu.bd', studentId: 'DEV-2022017', password: SHARED_PASSWORD, departmentCode: 'MTE' },
  { role: 'STUDENT', fullName: 'Rakibul Islam', email: 'student18@kyau.edu.bd', studentId: 'DEV-2022018', password: SHARED_PASSWORD, departmentCode: 'ICT' },
  { role: 'STUDENT', fullName: 'Jannatul Ferdous', email: 'student19@kyau.edu.bd', studentId: 'DEV-2022019', password: SHARED_PASSWORD, departmentCode: 'ICT' },
  { role: 'STUDENT', fullName: 'Sabbir Hossain', email: 'student20@kyau.edu.bd', studentId: 'DEV-2022020', password: SHARED_PASSWORD, departmentCode: 'ICT' },
];

// Legacy dev fixtures from the previous role vocabulary. Deactivated (not
// deleted) so they can no longer be used to sign in.
const RETIRED_EMAILS = [
  'deptadmin@kyau.edu.bd',
  'organizer@kyau.edu.bd',
  'committee@kyau.edu.bd',
  'volunteer@kyau.edu.bd',
  'facultystaff@kyau.edu.bd',
];

const prisma = new PrismaClient();

try {
  const departments = {};
  for (const [code, name] of Object.entries(DEPARTMENT_NAMES)) {
    departments[code] = await prisma.department.upsert({
      where: { code },
      update: {},
      create: { name, code },
    });
  }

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

    const department = departments[account.departmentCode];
    const studentOrder =
      account.role === 'STUDENT'
        ? ACCOUNTS.filter((item) => item.role === 'STUDENT').indexOf(account) + 1
        : 0;
    const phone =
      account.phone ??
      (account.role === 'STUDENT'
        ? `017${String(10000000 + studentOrder).slice(-8)}`
        : undefined);
    const identifiers = [
      { email: account.email },
      ...(account.studentId ? [{ studentId: account.studentId }] : []),
      ...(account.employeeId ? [{ employeeId: account.employeeId }] : []),
    ];
    const existing = await prisma.user.findFirst({
      where: { OR: identifiers },
      select: { id: true },
    });
    const user = existing
      ? await prisma.user.update({
          where: { id: existing.id },
          data: {
            status: 'ACTIVE',
            fullName: account.fullName,
            email: account.email,
            departmentId: department.id,
            ...(account.studentId ? { studentId: account.studentId } : {}),
            ...(account.employeeId ? { employeeId: account.employeeId } : {}),
            ...(phone ? { phone } : {}),
          },
        })
      : await prisma.user.create({
          data: {
            fullName: account.fullName,
            email: account.email,
            studentId: account.studentId,
            employeeId: account.employeeId,
            phone,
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
    const id = account.studentId ?? account.employeeId ?? '';
    console.log(
      `  ${(account.label ?? account.role).padEnd(12)} ${account.departmentCode}  ${account.email.padEnd(32)} ${id.padEnd(14)} ${account.password}`,
    );
  }
  if (retired.count > 0) {
    console.log(`  Deactivated ${retired.count} legacy dev account(s): ${RETIRED_EMAILS.join(', ')}`);
  }
} finally {
  await prisma.$disconnect();
}
