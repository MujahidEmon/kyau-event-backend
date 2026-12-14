-- Two-stage event approval, event-role expansion, assignment history,
-- registration flags, employee identifier, and the Resend email outbox.
--
-- Additive only: no column is dropped, no data is rewritten, and every new
-- required column has a default so existing rows stay valid.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

-- New two-stage approval statuses. `SUBMITTED` is retained as a legacy value.
ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'PENDING_HOD_APPROVAL';
ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'PENDING_SUPER_ADMIN_APPROVAL';

-- Event-scoped operational roles. Legacy assignment types remain valid.
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'EVENT_ORGANIZER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'ATTENDANCE_SCANNER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'REGISTRATION_MANAGER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'FOOD_MANAGER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'FINANCE_MANAGER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'CERTIFICATE_MANAGER';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'VOLUNTEER_COORDINATOR';
ALTER TYPE "AssignmentType" ADD VALUE IF NOT EXISTS 'EVENT_STAFF';

CREATE TYPE "EmailStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- ---------------------------------------------------------------------------
-- User: faculty/staff identifier
-- ---------------------------------------------------------------------------

ALTER TABLE "users" ADD COLUMN "employee_id" TEXT;
CREATE UNIQUE INDEX "users_employee_id_key" ON "users"("employee_id");

-- ---------------------------------------------------------------------------
-- Event: registration/participation policy flags
-- ---------------------------------------------------------------------------

ALTER TABLE "events" ADD COLUMN "faculty_registration_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "events" ADD COLUMN "students_must_register" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "events" ADD COLUMN "attendance_mandatory" BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Approval history metadata
-- ---------------------------------------------------------------------------

ALTER TABLE "event_status_history" ADD COLUMN "reviewer_authority" TEXT;
ALTER TABLE "event_status_history" ADD COLUMN "stage" TEXT;
ALTER TABLE "event_status_history" ADD COLUMN "decision" TEXT;

-- ---------------------------------------------------------------------------
-- Event assignments: custom roles
-- ---------------------------------------------------------------------------

ALTER TABLE "event_assignments" ADD COLUMN "custom_role_id" UUID;
ALTER TABLE "event_assignments" ADD COLUMN "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "event_assignments" ALTER COLUMN "assignment_type" DROP NOT NULL;

CREATE INDEX "event_assignments_custom_role_id_idx" ON "event_assignments"("custom_role_id");

-- Exactly one role source per assignment.
ALTER TABLE "event_assignments"
  ADD CONSTRAINT "event_assignments_role_source_check"
  CHECK (("assignment_type" IS NOT NULL) <> ("custom_role_id" IS NOT NULL));

-- A user may not be assigned the same custom role twice on one event.
CREATE UNIQUE INDEX "event_assignments_custom_role_unique"
  ON "event_assignments" ("event_id", "user_id", "custom_role_id")
  WHERE "custom_role_id" IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Per-event custom roles
-- ---------------------------------------------------------------------------

CREATE TABLE "event_custom_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_custom_roles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "event_custom_roles_event_id_name_key" ON "event_custom_roles"("event_id", "name");
CREATE INDEX "event_custom_roles_event_id_idx" ON "event_custom_roles"("event_id");

ALTER TABLE "event_custom_roles"
  ADD CONSTRAINT "event_custom_roles_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_custom_roles"
  ADD CONSTRAINT "event_custom_roles_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "event_assignments"
  ADD CONSTRAINT "event_assignments_custom_role_id_fkey"
  FOREIGN KEY ("custom_role_id") REFERENCES "event_custom_roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Assignment history (append-only, organizer-visible)
-- ---------------------------------------------------------------------------

CREATE TABLE "event_assignment_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "assignment_type" "AssignmentType",
    "custom_role_id" UUID,
    "action" TEXT NOT NULL,
    "actor_id" UUID,
    "permissions_snapshot" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_assignment_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "event_assignment_history_event_id_created_at_idx"
  ON "event_assignment_history"("event_id", "created_at");
CREATE INDEX "event_assignment_history_user_id_idx" ON "event_assignment_history"("user_id");

ALTER TABLE "event_assignment_history"
  ADD CONSTRAINT "event_assignment_history_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_assignment_history"
  ADD CONSTRAINT "event_assignment_history_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "event_assignment_history"
  ADD CONSTRAINT "event_assignment_history_actor_id_fkey"
  FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Email outbox (Resend)
-- ---------------------------------------------------------------------------

CREATE TABLE "email_outbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "dedupe_key" TEXT NOT NULL,
    "event_id" UUID,
    "to_email" CITEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "payload" JSONB,
    "status" "EmailStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "email_outbox_dedupe_key_key" ON "email_outbox"("dedupe_key");
CREATE INDEX "email_outbox_status_next_attempt_at_idx" ON "email_outbox"("status", "next_attempt_at");
CREATE INDEX "email_outbox_event_id_idx" ON "email_outbox"("event_id");
