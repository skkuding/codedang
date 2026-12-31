-- CreateEnum
CREATE TYPE "public"."PolicyType" AS ENUM ('TermsOfService', 'Privacy');

-- CreateTable
CREATE TABLE "public"."policy" (
    "id" SERIAL NOT NULL,
    "type" "public"."PolicyType" NOT NULL,
    "version" DATE NOT NULL,
    "requires_reagreement" BOOLEAN NOT NULL DEFAULT true,
    "create_time" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."user_policy_agreement" (
    "user_id" INTEGER NOT NULL,
    "policy_id" INTEGER NOT NULL,
    "agreed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_policy_agreement_pkey" PRIMARY KEY ("user_id","policy_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "policy_type_version_key" ON "public"."policy"("type", "version");

-- AddForeignKey
ALTER TABLE "public"."user_policy_agreement" ADD CONSTRAINT "user_policy_agreement_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."user_policy_agreement" ADD CONSTRAINT "user_policy_agreement_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "public"."policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
