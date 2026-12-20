-- AlterTable: the date of the last content change, apart from updated_at (which check-ins move)
ALTER TABLE "cruising_spots" ADD COLUMN "content_updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "cruising_spots" SET "content_updated_at" = "updated_at";
