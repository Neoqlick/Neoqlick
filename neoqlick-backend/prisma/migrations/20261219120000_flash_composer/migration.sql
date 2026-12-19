-- The Flash composer: the interactive stickers and mentions, the alt text, and the answers.

-- CreateEnum
CREATE TYPE "SwipeFlashAnswerKind" AS ENUM ('POLL', 'QUESTION', 'SLIDER');

-- AlterTable
ALTER TABLE "swipe_flashes" ADD COLUMN "stickers" JSONB,
ADD COLUMN "alt_text" VARCHAR(200);

-- AlterTable
ALTER TABLE "swipe_held_cases" ADD COLUMN "stickers" JSONB;

-- `stickers` is an array or SQL NULL (never the JSON null), and at most 16 KB as stored: the stored
-- form holds ids instead of names and the added keys, so it is larger than the 8 KB the client may
-- send. An EXPIRED row has none (the trigger below clears it; this check says nothing can leave one).
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_stickers_shape" CHECK (
  stickers IS NULL OR (jsonb_typeof(stickers) = 'array' AND octet_length(stickers::text) <= 16384)
);
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_stickers_expired" CHECK (
  status <> 'EXPIRED' OR stickers IS NULL
);
ALTER TABLE "swipe_held_cases" ADD CONSTRAINT "swipe_held_cases_stickers_shape" CHECK (
  stickers IS NULL OR (jsonb_typeof(stickers) = 'array' AND octet_length(stickers::text) <= 16384)
);

-- CreateTable
CREATE TABLE "swipe_flash_answers" (
    "flash_id" UUID NOT NULL,
    "viewer_id" UUID NOT NULL,
    "sticker_id" UUID NOT NULL,
    "kind" "SwipeFlashAnswerKind" NOT NULL,
    "choice" SMALLINT,
    "text" VARCHAR(200),
    "withdrawn" BOOLEAN NOT NULL DEFAULT false,
    "viewer_name" VARCHAR(30),

    CONSTRAINT "swipe_flash_answers_pkey" PRIMARY KEY ("flash_id","viewer_id","sticker_id")
);

-- CreateIndex
CREATE INDEX "swipe_flash_answers_viewer_id_idx" ON "swipe_flash_answers"("viewer_id");

-- AddForeignKey
ALTER TABLE "swipe_flash_answers" ADD CONSTRAINT "swipe_flash_answers_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flash_answers" ADD CONSTRAINT "swipe_flash_answers_viewer_id_fkey" FOREIGN KEY ("viewer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The shape of an answer, by kind. There is no creation time on purpose. A withdrawn answer (a
-- question's, deleted by the viewer) keeps neither the text nor the name.
ALTER TABLE "swipe_flash_answers" ADD CONSTRAINT "swipe_flash_answers_shape" CHECK (
  (kind = 'POLL' AND choice IN (0, 1) AND text IS NULL AND NOT withdrawn AND viewer_name IS NOT NULL)
  OR (kind = 'SLIDER' AND choice BETWEEN 0 AND 100 AND text IS NULL AND NOT withdrawn AND viewer_name IS NOT NULL)
  OR (kind = 'QUESTION' AND choice IS NULL AND (
        (NOT withdrawn AND text IS NOT NULL AND char_length(text) BETWEEN 1 AND 200 AND viewer_name IS NOT NULL)
        OR (withdrawn AND text IS NULL AND viewer_name IS NULL)))
);

-- The alt text and the stickers go with the file: the place's trigger function now also clears them
-- (a later migration that replaces this function again must keep them).
CREATE OR REPLACE FUNCTION swipe_flashes_clear_place() RETURNS trigger AS $$
BEGIN
  NEW.place_key := NULL;
  NEW.place_name := NULL;
  NEW.place_kind := NULL;
  NEW.place_lat := NULL;
  NEW.place_lon := NULL;
  NEW.place_x := NULL;
  NEW.place_y := NULL;
  NEW.place_w := NULL;
  NEW.place_h := NULL;
  NEW.place_rot := NULL;
  NEW.alt_text := NULL;
  NEW.stickers := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The stickers' own clock is the Flash's expiry, not its file: an archived or highlighted Flash
-- outlives its end, and a held or removed one keeps them for the team until it expires or the file
-- goes (the trigger above).
CREATE FUNCTION swipe_flashes_clear_stickers() RETURNS trigger AS $$
BEGIN
  NEW.stickers := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER swipe_flashes_clear_stickers
  BEFORE UPDATE OF status ON "swipe_flashes"
  FOR EACH ROW
  WHEN (NEW.status = 'EXPIRED')
  EXECUTE FUNCTION swipe_flashes_clear_stickers();
