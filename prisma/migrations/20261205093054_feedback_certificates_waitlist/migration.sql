-- CreateEnum
CREATE TYPE "CertificateStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "FeedbackQuestionType" AS ENUM ('RATING', 'TEXT', 'SINGLE_CHOICE', 'MULTI_CHOICE');

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "allow_waitlist" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "event_certificate_configs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT NOT NULL,
    "body_template" TEXT,
    "min_attendance_percentage" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_certificate_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "certificates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "registration_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "certificate_number" TEXT NOT NULL,
    "verification_code" TEXT NOT NULL,
    "status" "CertificateStatus" NOT NULL DEFAULT 'ACTIVE',
    "recipient_name" TEXT NOT NULL,
    "event_title" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ NOT NULL,
    "issued_by" UUID,
    "revoked_at" TIMESTAMPTZ,
    "revoked_reason" TEXT,
    "reissued_from_id" UUID,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_feedback_forms" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_feedback_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_questions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "form_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "question_type" "FeedbackQuestionType" NOT NULL,
    "options" JSONB,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "order_index" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_submissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "form_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_answers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "submission_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "rating" INTEGER,
    "value" TEXT,
    "value_json" JSONB,

    CONSTRAINT "feedback_answers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_certificate_configs_event_id_key" ON "event_certificate_configs"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_certificate_number_key" ON "certificates"("certificate_number");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_verification_code_key" ON "certificates"("verification_code");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_reissued_from_id_key" ON "certificates"("reissued_from_id");

-- CreateIndex
CREATE INDEX "certificates_event_id_status_idx" ON "certificates"("event_id", "status");

-- CreateIndex
CREATE INDEX "certificates_registration_id_idx" ON "certificates"("registration_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_feedback_forms_event_id_key" ON "event_feedback_forms"("event_id");

-- CreateIndex
CREATE INDEX "feedback_questions_form_id_order_index_idx" ON "feedback_questions"("form_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_submissions_registration_id_key" ON "feedback_submissions"("registration_id");

-- CreateIndex
CREATE INDEX "feedback_submissions_event_id_idx" ON "feedback_submissions"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_answers_submission_id_question_id_key" ON "feedback_answers"("submission_id", "question_id");

-- AddForeignKey
ALTER TABLE "event_certificate_configs" ADD CONSTRAINT "event_certificate_configs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_reissued_from_id_fkey" FOREIGN KEY ("reissued_from_id") REFERENCES "certificates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_feedback_forms" ADD CONSTRAINT "event_feedback_forms_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_questions" ADD CONSTRAINT "feedback_questions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "event_feedback_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_submissions" ADD CONSTRAINT "feedback_submissions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "event_feedback_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_submissions" ADD CONSTRAINT "feedback_submissions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_submissions" ADD CONSTRAINT "feedback_submissions_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_submissions" ADD CONSTRAINT "feedback_submissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_answers" ADD CONSTRAINT "feedback_answers_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "feedback_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_answers" ADD CONSTRAINT "feedback_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "feedback_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial unique index: at most one ACTIVE certificate per registration. A
-- plain unique constraint would forbid the revoke+reissue chain, which must keep
-- the revoked row for history (mirrors tickets_active_unique).
CREATE UNIQUE INDEX "certificates_active_unique" ON "certificates" ("registration_id") WHERE "status" = 'ACTIVE';

-- Rating answers are a 1..5 scale when present.
ALTER TABLE "feedback_answers" ADD CONSTRAINT "feedback_answers_rating_check" CHECK ("rating" IS NULL OR ("rating" >= 1 AND "rating" <= 5));
