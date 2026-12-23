-- AlterTable
ALTER TABLE "public"."user_oauth" ADD COLUMN     "access_token" TEXT,
ADD COLUMN     "access_token_expires_time" TIMESTAMP(3),
ADD COLUMN     "connected_time" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "id_token" TEXT,
ADD COLUMN     "refresh_token" TEXT,
ADD COLUMN     "refresh_token_expires_time" TIMESTAMP(3),
ADD COLUMN     "revoked_time" TIMESTAMP(3),
ADD COLUMN     "scope" TEXT,
ADD COLUMN     "token_type" TEXT;
