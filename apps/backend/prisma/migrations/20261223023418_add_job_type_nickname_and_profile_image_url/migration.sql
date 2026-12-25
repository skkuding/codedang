/*
  Warnings:

  - Added the required column `nickname` to the `user` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "public"."JobType" AS ENUM ('CollegeStudent', 'HighSchoolStudent', 'Employee', 'Other');

-- AlterTable
ALTER TABLE "public"."user" ADD COLUMN     "job_type" "public"."JobType" NOT NULL DEFAULT 'CollegeStudent',
ADD COLUMN     "nickname" TEXT;

-- Backfill nickname with username
UPDATE "public"."user"
SET "nickname" = "username"
WHERE "nickname" IS NULL;

-- Make nickname required
ALTER TABLE "public"."user" ALTER COLUMN "nickname" SET NOT NULL;

-- AlterTable
ALTER TABLE "public"."user_profile" ADD COLUMN     "profile_image_url" TEXT NOT NULL DEFAULT '';

-- Backfill profile_image_url with DiceBear avatar URLs based on username
UPDATE "public"."user_profile" AS up
SET "profile_image_url" = 'https://api.dicebear.com/9.x/notionists/svg?seed=' || u."username"
FROM "public"."user" AS u
WHERE up."user_id" = u."id" AND up."profile_image_url" = '';
