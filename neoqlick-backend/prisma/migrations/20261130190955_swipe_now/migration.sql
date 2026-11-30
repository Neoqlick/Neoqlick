-- CreateEnum
CREATE TYPE "SwipeNowIntention" AS ENUM ('CHAT', 'DRINK', 'WALK', 'DATE', 'FUN');

-- AlterTable
ALTER TABLE "swipe_profiles" ADD COLUMN     "now_count_since" TIMESTAMPTZ(3),
ADD COLUMN     "now_started_today" INTEGER;

-- CreateTable
CREATE TABLE "swipe_availabilities" (
    "user_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "city_id" VARCHAR(90) NOT NULL,
    "intention" "SwipeNowIntention" NOT NULL,
    "line" VARCHAR(80),
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "hidden_at" TIMESTAMPTZ(3),
    "reviewed_at" TIMESTAMPTZ(3),

    CONSTRAINT "swipe_availabilities_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "swipe_now_choices" (
    "viewer_availability_id" UUID NOT NULL,
    "target_availability_id" UUID NOT NULL,
    "interested" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_now_choices_pkey" PRIMARY KEY ("viewer_availability_id","target_availability_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "swipe_availabilities_id_key" ON "swipe_availabilities"("id");

-- CreateIndex
CREATE INDEX "swipe_availabilities_city_id_expires_at_idx" ON "swipe_availabilities"("city_id", "expires_at");

-- CreateIndex
CREATE INDEX "swipe_availabilities_expires_at_idx" ON "swipe_availabilities"("expires_at");

-- CreateIndex
CREATE INDEX "swipe_now_choices_target_availability_id_idx" ON "swipe_now_choices"("target_availability_id");

-- AddForeignKey
ALTER TABLE "swipe_availabilities" ADD CONSTRAINT "swipe_availabilities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_now_choices" ADD CONSTRAINT "swipe_now_choices_viewer_availability_id_fkey" FOREIGN KEY ("viewer_availability_id") REFERENCES "swipe_availabilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_now_choices" ADD CONSTRAINT "swipe_now_choices_target_availability_id_fkey" FOREIGN KEY ("target_availability_id") REFERENCES "swipe_availabilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
