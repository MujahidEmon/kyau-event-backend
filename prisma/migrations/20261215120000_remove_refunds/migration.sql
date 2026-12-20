-- Remove the refunds feature for this version.
-- Preserve any previously recorded REFUNDED rows as VERIFIED before dropping
-- the value from the enum (the refund table is dropped below).

UPDATE "registrations" SET "payment_status" = 'VERIFIED' WHERE "payment_status" = 'REFUNDED';
UPDATE "payment_submissions" SET "status" = 'VERIFIED' WHERE "status" = 'REFUNDED';

DROP TABLE IF EXISTS "refunds";
DROP TYPE IF EXISTS "RefundStatus";

-- The partial unique index predicate references the enum type; it must be
-- dropped while the enum is swapped, then recreated against the new type.
DROP INDEX IF EXISTS "payment_reference_unique";

ALTER TYPE "PaymentStatus" RENAME TO "PaymentStatus_old";
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'WAIVED', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED');

ALTER TABLE "registrations" ALTER COLUMN "payment_status" DROP DEFAULT;
ALTER TABLE "registrations" ALTER COLUMN "payment_status" TYPE "PaymentStatus" USING "payment_status"::text::"PaymentStatus";
ALTER TABLE "registrations" ALTER COLUMN "payment_status" SET DEFAULT 'UNPAID';

ALTER TABLE "payment_submissions" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "payment_submissions" ALTER COLUMN "status" TYPE "PaymentStatus" USING "status"::text::"PaymentStatus";
ALTER TABLE "payment_submissions" ALTER COLUMN "status" SET DEFAULT 'SUBMITTED';

DROP TYPE "PaymentStatus_old";

CREATE UNIQUE INDEX "payment_reference_unique"
  ON "payment_submissions" ("method", "reference_normalized")
  WHERE "status" NOT IN ('REJECTED');
