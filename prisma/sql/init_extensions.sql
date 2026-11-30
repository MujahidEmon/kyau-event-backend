-- Required PostgreSQL extensions. MUST run before any CREATE TABLE in the
-- migration (the schema uses the `citext` type and `gen_random_uuid()`).
-- This file is prepended to the initial Prisma migration.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
