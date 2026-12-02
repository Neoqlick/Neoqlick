-- CreateEnum
CREATE TYPE "SwipeModerationNoticeKind" AS ENUM ('FLASH_HIDDEN', 'FLASH_REMOVED', 'FLASH_RESTORED', 'NOW_HIDDEN', 'SUSPENDED', 'PHOTO_REMOVED');

-- CreateEnum
CREATE TYPE "SwipeAppealStatus" AS ENUM ('OPEN', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SwipeHeldCaseKind" AS ENUM ('FLASH', 'NOW');

-- CreateEnum
CREATE TYPE "SwipeHeldCaseDecision" AS ENUM ('NO_ACTION', 'REMOVE');

-- AlterTable
ALTER TABLE "swipe_photos" ADD COLUMN "highlight" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "swipe_social_days" (
    "day" DATE NOT NULL,
    "key" VARCHAR(60) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "swipe_social_days_pkey" PRIMARY KEY ("day","key")
);

-- CreateTable
CREATE TABLE "swipe_moderation_notices" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "SwipeModerationNoticeKind" NOT NULL,
    "flash_ref" VARCHAR(12),
    "blocked_hash" VARCHAR(16),
    "reason" VARCHAR(300),
    "rule_text" VARCHAR(500) NOT NULL,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "facts" VARCHAR(1000) NOT NULL,
    "reversed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appeal_until" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "swipe_moderation_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_appeals" (
    "id" UUID NOT NULL,
    "notice_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "message" VARCHAR(2000) NOT NULL,
    "status" "SwipeAppealStatus" NOT NULL DEFAULT 'OPEN',
    "answer" VARCHAR(2000),
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_held_cases" (
    "id" UUID NOT NULL,
    "kind" "SwipeHeldCaseKind" NOT NULL,
    "flash_ref" VARCHAR(12),
    "storage_key" TEXT,
    "hash" VARCHAR(16),
    "category" "SwipeReportReason" NOT NULL,
    "reports" JSONB NOT NULL,
    "author_nickname" VARCHAR(30),
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),
    "decision" "SwipeHeldCaseDecision",
    "file_keep_until" TIMESTAMPTZ(3),
    "preserve" BOOLEAN NOT NULL DEFAULT false,
    "preserve_note" VARCHAR(1000),

    CONSTRAINT "swipe_held_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "swipe_moderation_notices_user_id_created_at_idx" ON "swipe_moderation_notices"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_appeals_notice_id_key" ON "swipe_appeals"("notice_id");

-- CreateIndex
CREATE INDEX "swipe_appeals_status_created_at_idx" ON "swipe_appeals"("status", "created_at");

-- CreateIndex
CREATE INDEX "swipe_appeals_user_id_idx" ON "swipe_appeals"("user_id");

-- CreateIndex
CREATE INDEX "swipe_appeals_reviewed_by_id_idx" ON "swipe_appeals"("reviewed_by_id");

-- CreateIndex
CREATE INDEX "swipe_held_cases_decided_at_idx" ON "swipe_held_cases"("decided_at");

-- CreateIndex
CREATE INDEX "swipe_held_cases_storage_key_idx" ON "swipe_held_cases"("storage_key");

-- AddForeignKey
ALTER TABLE "swipe_moderation_notices" ADD CONSTRAINT "swipe_moderation_notices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_appeals" ADD CONSTRAINT "swipe_appeals_notice_id_fkey" FOREIGN KEY ("notice_id") REFERENCES "swipe_moderation_notices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_appeals" ADD CONSTRAINT "swipe_appeals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_appeals" ADD CONSTRAINT "swipe_appeals_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
