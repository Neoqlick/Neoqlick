-- AlterTable
ALTER TABLE "swipe_photos" ALTER COLUMN "status" SET DEFAULT 'LIVE';

-- AlterTable
ALTER TABLE "swipe_profiles" ADD COLUMN     "uploads_since" TIMESTAMPTZ(3),
ADD COLUMN     "uploads_today" INTEGER;
