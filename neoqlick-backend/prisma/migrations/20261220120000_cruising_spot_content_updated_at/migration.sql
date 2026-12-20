-- AlterTable: the date of the last content change, apart from updated_at (which check-ins move)
ALTER TABLE "cruising_spots" ADD COLUMN "content_updated_at" TIMESTAMPTZ(3);
UPDATE "cruising_spots" SET "content_updated_at" = "updated_at";
ALTER TABLE "cruising_spots" ALTER COLUMN "content_updated_at" SET NOT NULL;
ALTER TABLE "cruising_spots" ALTER COLUMN "content_updated_at" SET DEFAULT CURRENT_TIMESTAMP;
