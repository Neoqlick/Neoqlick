-- CreateEnum
CREATE TYPE "SwipeSocialFeature" AS ENUM ('FLASH', 'NOW');

-- CreateEnum
CREATE TYPE "SwipeSocialStage" AS ENUM ('OFF', 'TEAM', 'INVITED', 'EVERYONE');

-- CreateTable
CREATE TABLE "swipe_social_switches" (
    "feature" "SwipeSocialFeature" NOT NULL,
    "stage" "SwipeSocialStage" NOT NULL DEFAULT 'OFF',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,

    CONSTRAINT "swipe_social_switches_pkey" PRIMARY KEY ("feature")
);

-- CreateTable
CREATE TABLE "swipe_social_invites" (
    "user_id" UUID NOT NULL,
    "feature" "SwipeSocialFeature" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "by_id" UUID,

    CONSTRAINT "swipe_social_invites_pkey" PRIMARY KEY ("user_id","feature")
);

-- CreateTable
CREATE TABLE "swipe_now_cities" (
    "id" VARCHAR(80) NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "stage" "SwipeSocialStage" NOT NULL DEFAULT 'OFF',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_now_cities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "swipe_social_switches_updated_by_id_idx" ON "swipe_social_switches"("updated_by_id");

-- CreateIndex
CREATE INDEX "swipe_social_invites_by_id_idx" ON "swipe_social_invites"("by_id");

-- CreateIndex
CREATE INDEX "swipe_now_cities_country_code_idx" ON "swipe_now_cities"("country_code");

-- AddForeignKey
ALTER TABLE "swipe_social_switches" ADD CONSTRAINT "swipe_social_switches_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_social_invites" ADD CONSTRAINT "swipe_social_invites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_social_invites" ADD CONSTRAINT "swipe_social_invites_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
