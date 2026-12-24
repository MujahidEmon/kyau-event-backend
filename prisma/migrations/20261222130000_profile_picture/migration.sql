ALTER TYPE "MediaPurpose" ADD VALUE IF NOT EXISTS 'PROFILE_PHOTO';

ALTER TABLE "users" ADD COLUMN "avatar_media_id" UUID;

CREATE UNIQUE INDEX "users_avatar_media_id_key" ON "users"("avatar_media_id");

ALTER TABLE "users" ADD CONSTRAINT "users_avatar_media_id_fkey"
  FOREIGN KEY ("avatar_media_id") REFERENCES "media_assets"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
