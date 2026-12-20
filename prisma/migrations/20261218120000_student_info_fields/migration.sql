-- Student info schema alignment:
--   Student Name -> users.full_name
--   Student Id   -> users.student_id
--   Contact no   -> users.phone (updateable via PATCH /users/me)
--   Email        -> users.email (updateable via PATCH /users/me)
--   Department   -> users.department_id
--
-- The physical column stays `phone` so existing API/client mappings continue
-- to work; the comments document the student-info contract in the database.
COMMENT ON COLUMN "users"."full_name" IS 'Student Name';
COMMENT ON COLUMN "users"."student_id" IS 'Student Id';
COMMENT ON COLUMN "users"."phone" IS 'Contact no (updateable via PATCH /users/me)';
COMMENT ON COLUMN "users"."email" IS 'Email (updateable via PATCH /users/me)';
COMMENT ON COLUMN "users"."department_id" IS 'Student Department';

ALTER TABLE "users"
  ADD CONSTRAINT "users_full_name_not_blank_check"
    CHECK (length(btrim("full_name")) > 0),
  ADD CONSTRAINT "users_email_not_blank_check"
    CHECK (length(btrim("email"::text)) > 0),
  ADD CONSTRAINT "users_student_id_not_blank_check"
    CHECK ("student_id" IS NULL OR length(btrim("student_id")) > 0),
  ADD CONSTRAINT "users_phone_not_blank_check"
    CHECK ("phone" IS NULL OR length(btrim("phone")) > 0);
