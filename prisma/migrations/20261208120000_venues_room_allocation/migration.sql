-- Venues and room allocation requests (PROJECT_CONTEXT §5.4).
--
-- Adds a first-class Venue entity plus VenueAllocation (the request/approval
-- workflow that makes a room "booked"). Events gain an optional `venue_id` FK;
-- the legacy free-text `venue` column is retained as a fallback for off-campus
-- locations.

-- CreateEnum
CREATE TYPE "VenueStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "VenueAllocationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "events" ADD COLUMN "venue_id" UUID;

-- CreateTable
CREATE TABLE "venues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "location" TEXT,
    "capacity" INTEGER,
    "description" TEXT,
    "department_id" UUID,
    "status" "VenueStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "venues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "venue_allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "venue_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "status" "VenueAllocationStatus" NOT NULL DEFAULT 'PENDING',
    "start_at" TIMESTAMPTZ NOT NULL,
    "end_at" TIMESTAMPTZ NOT NULL,
    "purpose" TEXT,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ,
    "review_note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "venue_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "venues_status_idx" ON "venues"("status");

-- CreateIndex
CREATE INDEX "venues_department_id_idx" ON "venues"("department_id");

-- CreateIndex
CREATE INDEX "venue_allocations_event_id_status_idx" ON "venue_allocations"("event_id", "status");

-- CreateIndex
CREATE INDEX "venue_allocations_venue_id_status_idx" ON "venue_allocations"("venue_id", "status");

-- CreateIndex
CREATE INDEX "venue_allocations_venue_id_start_at_end_at_idx" ON "venue_allocations"("venue_id", "start_at", "end_at");

-- CreateIndex
CREATE INDEX "venue_allocations_status_created_at_idx" ON "venue_allocations"("status", "created_at");

-- CreateIndex
CREATE INDEX "venue_allocations_department_id_idx" ON "venue_allocations"("department_id");

-- CreateIndex
CREATE INDEX "events_venue_id_idx" ON "events"("venue_id");

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venues" ADD CONSTRAINT "venues_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venues" ADD CONSTRAINT "venues_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venue_allocations" ADD CONSTRAINT "venue_allocations_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venue_allocations" ADD CONSTRAINT "venue_allocations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venue_allocations" ADD CONSTRAINT "venue_allocations_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venue_allocations" ADD CONSTRAINT "venue_allocations_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venue_allocations" ADD CONSTRAINT "venue_allocations_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Unique room names per department. A plain UNIQUE(department_id, name) would
-- NOT constrain university-wide rooms (department_id IS NULL compares as
-- distinct in SQL), so the department-scoped case keeps the ordinary index and
-- the university-wide case gets a NULL-aware partial unique index.
CREATE UNIQUE INDEX "venues_department_id_name_key" ON "venues"("department_id", "name");
CREATE UNIQUE INDEX "venues_university_wide_name_key" ON "venues"("name") WHERE "department_id" IS NULL;

-- Room-booking integrity -----------------------------------------------------

-- At most one PENDING-or-APPROVED request per (event, venue). An event MAY hold
-- allocations for several different rooms (parallel sessions), but it may not
-- hold two competing requests for the same room. Rejected/cancelled rows are
-- excluded so a room can be re-requested after a decline.
CREATE UNIQUE INDEX "venue_allocations_active_event_venue_unique"
  ON "venue_allocations" ("event_id", "venue_id")
  WHERE "status" IN ('PENDING', 'APPROVED');

-- A booking must have a positive window.
ALTER TABLE "venue_allocations"
  ADD CONSTRAINT "venue_allocations_time_order_check" CHECK ("end_at" > "start_at");

-- Approved bookings of the same room cannot overlap in time. PostgreSQL enforces
-- this with an exclusion constraint over a tstzrange, which is the only
-- race-proof way to prevent double-booking across concurrent transactions.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "venue_allocations"
  ADD CONSTRAINT "venue_allocations_no_overlap"
  EXCLUDE USING gist (
    "venue_id" WITH =,
    tstzrange("start_at", "end_at", '[)') WITH &&
  )
  WHERE ("status" = 'APPROVED');

-- A room's capacity is optional but must be positive when present.
ALTER TABLE "venues"
  ADD CONSTRAINT "venues_capacity_positive_check" CHECK ("capacity" IS NULL OR "capacity" > 0);
