-- AlterTable
ALTER TABLE "swipe_profiles" ADD COLUMN     "profile_misses" INTEGER,
ADD COLUMN     "profile_misses_since" TIMESTAMPTZ(3);
