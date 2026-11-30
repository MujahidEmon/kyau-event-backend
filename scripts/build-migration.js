// Rebuilds the initial Prisma migration so it includes:
//   1. prisma/sql/init_extensions.sql  (prepended — citext/pgcrypto before tables)
//   2. the Prisma-generated DDL          (middle)
//   3. prisma/sql/init_constraints.sql   (appended — partial indexes, CHECKs)
//
// Usage: node scripts/build-migration.js [path-to-migration.sql]
// Defaults to the single migration folder under prisma/migrations.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

function resolveMigration(arg) {
  if (arg) return arg;
  const dir = join(root, 'prisma', 'migrations');
  const folders = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  if (folders.length !== 1) {
    throw new Error(`Expected exactly one migration folder, found ${folders.length}: ${folders.join(', ')}`);
  }
  return join(dir, folders[0], 'migration.sql');
}

const migrationPath = resolveMigration(process.argv[2]);
const extensions = readFileSync(join(root, 'prisma', 'sql', 'init_extensions.sql'), 'utf8').trim();
const constraints = readFileSync(join(root, 'prisma', 'sql', 'init_constraints.sql'), 'utf8').trim();

// Strip a previously injected extensions/constraints block so the script is idempotent.
const MARK_EXT = '-- >>> init_extensions (generated) >>>';
const MARK_CON = '-- >>> init_constraints (generated) >>>';
let ddl = existsSync(migrationPath) ? readFileSync(migrationPath, 'utf8') : '';

const cutAt = [ddl.indexOf(MARK_EXT), ddl.indexOf(MARK_CON)].filter((i) => i >= 0);
if (cutAt.length > 0) {
  ddl = ddl.slice(0, Math.min(...cutAt));
}
ddl = ddl.trim();

const output = [
  MARK_EXT,
  extensions,
  '-- <<< init_extensions <<<',
  '',
  ddl,
  '',
  MARK_CON,
  constraints,
  '-- <<< init_constraints <<<',
  '',
].join('\n');

writeFileSync(migrationPath, output);
console.log(`Rebuilt migration: ${migrationPath}`);
