-- AlterEnum
ALTER TYPE "SwipeReportStatus" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "swipe_reports" ADD COLUMN     "authority_notified_at" TIMESTAMPTZ(3),
ADD COLUMN     "authority_notified_by_id" UUID,
ADD COLUMN     "confirmed_at" TIMESTAMPTZ(3),
ALTER COLUMN "reporter_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "swipe_reports_reporter_id_idx" ON "swipe_reports"("reporter_id");

-- CreateIndex
CREATE INDEX "swipe_reports_authority_notified_by_id_idx" ON "swipe_reports"("authority_notified_by_id");

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_authority_notified_by_id_fkey" FOREIGN KEY ("authority_notified_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
