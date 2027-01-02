-- Videos in Swipe's photos and Flashes: the columns and the new values. Additive and safe with the
-- running version: every new column is nullable or has a default, `storage_key` of a photo may be
-- null only for a row the running version never writes, and the new enum values are written by
-- nobody until the code that converts videos is deployed. The values are only added here and first
-- used in the next migration (PostgreSQL does not let a value be used in the transaction that adds it).
CREATE TYPE "SwipeMediaKind" AS ENUM ('PHOTO', 'VIDEO');

ALTER TYPE "SwipePhotoStatus" ADD VALUE 'PROCESSING';
ALTER TYPE "SwipePhotoStatus" ADD VALUE 'FAILED';
ALTER TYPE "SwipeFlashStatus" ADD VALUE 'PROCESSING';
ALTER TYPE "SwipeFlashStatus" ADD VALUE 'FAILED';

ALTER TABLE "swipe_photos"
  ADD COLUMN "kind" "SwipeMediaKind" NOT NULL DEFAULT 'PHOTO',
  ADD COLUMN "poster_key" TEXT,
  ADD COLUMN "duration_seconds" INTEGER,
  ADD COLUMN "has_audio" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "failure" VARCHAR(20),
  ADD COLUMN "size_bytes" INTEGER,
  ADD COLUMN "attempts" SMALLINT NOT NULL DEFAULT 0,
  ALTER COLUMN "storage_key" DROP NOT NULL;

ALTER TABLE "swipe_flashes"
  ADD COLUMN "kind" "SwipeMediaKind" NOT NULL DEFAULT 'PHOTO',
  ADD COLUMN "poster_key" TEXT,
  ADD COLUMN "duration_seconds" INTEGER,
  ADD COLUMN "has_audio" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "failure" VARCHAR(20),
  ADD COLUMN "size_bytes" INTEGER,
  ADD COLUMN "attempts" SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE "swipe_held_cases"
  ADD COLUMN "media_kind" "SwipeMediaKind" NOT NULL DEFAULT 'PHOTO',
  ADD COLUMN "poster_key" TEXT,
  ADD COLUMN "size_bytes" INTEGER;

CREATE UNIQUE INDEX "swipe_photos_poster_key_key" ON "swipe_photos"("poster_key");
CREATE UNIQUE INDEX "swipe_flashes_poster_key_key" ON "swipe_flashes"("poster_key");
