// Idempotent seed. Safe to rerun.
// Seeds ONLY: the seven system roles and the six approved event categories.
// Never seeds demo users, passwords, or business data.
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const ROLES = [
  { name: 'SUPER_ADMIN', scopeType: 'GLOBAL', description: 'Full system-level administration' },
  { name: 'DEPT_ADMIN', scopeType: 'DEPARTMENT', description: 'Department-scoped administration' },
  { name: 'ORGANIZER', scopeType: 'EVENT', description: 'Faculty / event organizer' },
  { name: 'STUDENT', scopeType: 'SELF', description: 'Student participant' },
  { name: 'COMMITTEE_MEMBER', scopeType: 'EVENT', description: 'Assigned committee member' },
  { name: 'VOLUNTEER', scopeType: 'EVENT', description: 'Assigned volunteer' },
  { name: 'GUEST', scopeType: 'SELF', description: 'External participant (optional)' },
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

async function main() {
  const roleCount = await seedRoles();
  const categoryCount = await seedCategories();
  console.log(`Seeded ${roleCount} roles and ${categoryCount} categories (idempotent).`);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
