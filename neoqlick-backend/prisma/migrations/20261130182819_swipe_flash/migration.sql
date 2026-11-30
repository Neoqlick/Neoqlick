-- CreateEnum
CREATE TYPE "SwipeReportAbout" AS ENUM ('OTHER', 'FLASH', 'NOW');

-- CreateEnum
CREATE TYPE "SwipeFlashStatus" AS ENUM ('LIVE', 'EXPIRED', 'HIDDEN', 'REMOVED', 'HELD');

-- CreateEnum
CREATE TYPE "SwipeFlashHiddenCause" AS ENUM ('REPORT', 'TAKEDOWN', 'TEAM', 'SUSPENSION');

-- CreateEnum
CREATE TYPE "SwipeFlashEndReason" AS ENUM ('TIME', 'AUTHOR', 'TEAM', 'STANDING');

-- CreateEnum
CREATE TYPE "SwipeFlashViewMode" AS ENUM ('WINDOW', 'ONCE');

-- CreateEnum
CREATE TYPE "SwipeFlashAudience" AS ENUM ('DECK', 'MATCHES');

-- AlterTable
ALTER TABLE "swipe_reports" ADD COLUMN     "about" "SwipeReportAbout" NOT NULL DEFAULT 'OTHER',
ADD COLUMN     "flash_id" UUID;

-- AlterTable
ALTER TABLE "swipe_takedowns" ADD COLUMN     "flash_id" UUID;

-- CreateTable
CREATE TABLE "swipe_flashes" (
    "id" UUID NOT NULL,
    "ref" VARCHAR(12) NOT NULL,
    "owner_id" UUID NOT NULL,
    "storage_key" TEXT,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "hash" VARCHAR(16) NOT NULL,
    "view_mode" "SwipeFlashViewMode" NOT NULL,
    "audience" "SwipeFlashAudience" NOT NULL,
    "status" "SwipeFlashStatus" NOT NULL DEFAULT 'LIVE',
    "hidden_cause" "SwipeFlashHiddenCause",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" "SwipeFlashEndReason",
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by_id" UUID,
    "restored_at" TIMESTAMPTZ(3),
    "file_keep_until" TIMESTAMPTZ(3),
    "preserve" BOOLEAN NOT NULL DEFAULT false,
    "preserve_note" VARCHAR(1000),
    "preserved_by_id" UUID,
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "watermarked" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "swipe_flashes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "swipe_flashes_ref_key" ON "swipe_flashes"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_flashes_storage_key_key" ON "swipe_flashes"("storage_key");

-- CreateIndex
CREATE INDEX "swipe_flashes_status_expires_at_idx" ON "swipe_flashes"("status", "expires_at");

-- CreateIndex
CREATE INDEX "swipe_flashes_status_file_keep_until_idx" ON "swipe_flashes"("status", "file_keep_until");

-- CreateIndex
CREATE INDEX "swipe_flashes_owner_id_created_at_idx" ON "swipe_flashes"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "swipe_flashes_status_reviewed_at_created_at_idx" ON "swipe_flashes"("status", "reviewed_at", "created_at");

-- CreateIndex
CREATE INDEX "swipe_flashes_hash_idx" ON "swipe_flashes"("hash");

-- CreateIndex
CREATE INDEX "swipe_flashes_reviewed_by_id_idx" ON "swipe_flashes"("reviewed_by_id");

-- CreateIndex
CREATE INDEX "swipe_flashes_preserved_by_id_idx" ON "swipe_flashes"("preserved_by_id");

-- CreateIndex
CREATE INDEX "swipe_reports_flash_id_idx" ON "swipe_reports"("flash_id");

-- CreateIndex
CREATE INDEX "swipe_takedowns_flash_id_idx" ON "swipe_takedowns"("flash_id");

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_takedowns" ADD CONSTRAINT "swipe_takedowns_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_preserved_by_id_fkey" FOREIGN KEY ("preserved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
