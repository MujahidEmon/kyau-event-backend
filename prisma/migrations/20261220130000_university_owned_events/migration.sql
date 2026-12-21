-- Admin and Super Admin events are university-owned and have no owning department.
-- Venue allocations for those events likewise carry no department.
ALTER TABLE "events" ALTER COLUMN "department_id" DROP NOT NULL;
ALTER TABLE "venue_allocations" ALTER COLUMN "department_id" DROP NOT NULL;
