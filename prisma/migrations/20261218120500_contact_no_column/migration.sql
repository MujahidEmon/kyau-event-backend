-- Align the physical column with the student-info field name.
-- Prisma keeps the field name `phone` mapped to this column so the API
-- contract (`phone`) stays backward-compatible.
ALTER TABLE "users" RENAME COLUMN "phone" TO "contact_no";

COMMENT ON COLUMN "users"."full_name" IS 'Student Name';
COMMENT ON COLUMN "users"."student_id" IS 'Student Id';
COMMENT ON COLUMN "users"."contact_no" IS 'Contact no (updateable via PATCH /users/me)';
COMMENT ON COLUMN "users"."email" IS 'Email (updateable via PATCH /users/me)';
COMMENT ON COLUMN "users"."department_id" IS 'Student Department';
