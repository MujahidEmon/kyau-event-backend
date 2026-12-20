// Idempotent seed. Safe to rerun.
// Seeds: the system roles, the six approved event categories, and the
// default university-wide venue catalogue. Never seeds demo users, passwords, or
// business data.
import { existsSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

// Prisma's CLI loads `.env` for migrate/generate, but a plain `node prisma/seed.js`
// does not — so `npm run prisma:seed` would fail with DATABASE_URL missing.
// Load it the same way src/config/env.js does.
if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const prisma = new PrismaClient();

const ROLES = [
  { name: 'SUPER_ADMIN', scopeType: 'GLOBAL', description: 'Full system-level administration' },
  { name: 'ADMIN', scopeType: 'GLOBAL', description: 'University-wide event administration' },
  // Head of Department is the department-scoped DEPT_ADMIN role (documented
  // mapping); there is no separate HOD role.
  { name: 'DEPT_ADMIN', scopeType: 'DEPARTMENT', description: 'Department-scoped administration (Head of Department)' },
  { name: 'FACULTY', scopeType: 'DEPARTMENT', description: 'Faculty member / event organizer' },
  { name: 'FACULTY_STAFF', scopeType: 'SELF', description: 'Faculty staff (assigned event duties)' },
  // Legacy alias of FACULTY, kept for existing grants and clients.
  { name: 'ORGANIZER', scopeType: 'DEPARTMENT', description: 'Legacy faculty / event organizer alias' },
  { name: 'STUDENT', scopeType: 'SELF', description: 'Student participant' },
  { name: 'COMMITTEE_MEMBER', scopeType: 'EVENT', description: 'Assigned committee member' },
  { name: 'VOLUNTEER', scopeType: 'EVENT', description: 'Assigned volunteer' },
  { name: 'GUEST', scopeType: 'SELF', description: 'External participant (optional)' },
];

// Academic departments/programmes. Codes are stable identifiers used by
// department-scoped roles, reports, and client filters.
const DEPARTMENTS = [
  { name: 'Bachelor of Arts (Hons.) in English', code: 'ENG' },
  { name: 'Bachelor of Computer Science & Engineering', code: 'CSE' },
  { name: 'Bachelor of Business Administration', code: 'BBA' },
  { name: 'Bachelor of Pharmacy', code: 'PHR' },
  { name: 'Bachelor of Science in Biochemistry & Biotechnology', code: 'BBT' },
  { name: 'Bachelor of Science in Microbiology', code: 'MIC' },
  { name: 'Bachelor of Science in Electrical & Electronics Engineering', code: 'EEE' },
  { name: 'Bachelor of Laws', code: 'LAW' },
  { name: 'Bachelor of Science in Mechatronics Engineering', code: 'MTE' },
  { name: 'Bachelor of Science in Information & Communication Technology', code: 'ICT' },
];

// Exactly the six approved categories (PROJECT_CONTEXT.md §2.1).
const CATEGORIES = [
  { name: 'Seminar', slug: 'seminar', displayOrder: 1 },
  { name: 'Workshop', slug: 'workshop', displayOrder: 2 },
  { name: 'Conference', slug: 'conference', displayOrder: 3 },
  { name: 'Training Session', slug: 'training-session', displayOrder: 4 },
  { name: 'Department Tour', slug: 'department-tour', displayOrder: 5 },
  { name: 'Cultural Program', slug: 'cultural-program', displayOrder: 6 },
];

async function seedRoles() {
  for (const role of ROLES) {
    await prisma.role.upsert({
      where: { name: role.name },
      update: { scopeType: role.scopeType, description: role.description, isSystem: true },
      create: { ...role, isSystem: true },
    });
  }
  return ROLES.length;
}

async function seedDepartments() {
  for (const department of DEPARTMENTS) {
    await prisma.department.upsert({
      where: { code: department.code },
      update: { name: department.name },
      create: { ...department, status: 'ACTIVE' },
    });
  }
  return DEPARTMENTS.length;
}

async function seedCategories() {
  for (const category of CATEGORIES) {
    await prisma.eventCategory.upsert({
      where: { slug: category.slug },
      update: { name: category.name, displayOrder: category.displayOrder },
      create: category,
    });
  }
  return CATEGORIES.length;
}

// University-wide rooms (department_id IS NULL). Administrators can add more at
// runtime through POST /api/v1/venues. Upserted by (name) under the
// university-wide partial unique index, so re-running is safe.
const VENUES = [
  { name: 'Main Auditorium', location: 'Administrative Building, Ground Floor', capacity: 600 },
  { name: 'Central Seminar Hall', location: 'Academic Building 1, 2nd Floor', capacity: 250 },
  { name: 'Conference Room', location: 'Administrative Building, 3rd Floor', capacity: 80 },
  { name: 'Multipurpose Hall', location: 'Student Center, Ground Floor', capacity: 400 },
];

async function seedVenues() {
  for (const venue of VENUES) {
    const existing = await prisma.venue.findFirst({
      where: { name: venue.name, departmentId: null },
      select: { id: true },
    });
    if (existing) {
      await prisma.venue.update({ where: { id: existing.id }, data: venue });
    } else {
      await prisma.venue.create({ data: { ...venue, departmentId: null } });
    }
  }
  return VENUES.length;
}

async function main() {
  const roleCount = await seedRoles();
  const departmentCount = await seedDepartments();
  const categoryCount = await seedCategories();
  const venueCount = await seedVenues();
  console.log(
    `Seeded ${roleCount} roles, ${departmentCount} departments, ${categoryCount} categories and ${venueCount} venues (idempotent).`,
  );
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
