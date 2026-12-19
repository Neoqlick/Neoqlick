-- AlterTable
ALTER TABLE "swipe_flashes" ADD COLUMN     "place_h" DOUBLE PRECISION,
ADD COLUMN     "place_key" VARCHAR(24),
ADD COLUMN     "place_kind" VARCHAR(40),
ADD COLUMN     "place_lat" DOUBLE PRECISION,
ADD COLUMN     "place_lon" DOUBLE PRECISION,
ADD COLUMN     "place_name" VARCHAR(80),
ADD COLUMN     "place_rot" DOUBLE PRECISION,
ADD COLUMN     "place_w" DOUBLE PRECISION,
ADD COLUMN     "place_x" DOUBLE PRECISION,
ADD COLUMN     "place_y" DOUBLE PRECISION;

-- CreateIndex
CREATE INDEX "swipe_flashes_place_key_idx" ON "swipe_flashes"("place_key");

-- The shape of a place: an OSM place has a name and its own coordinates and a plain label has neither
-- a key, a kind nor coordinates; the label's box is set exactly when `place_name` is (all five parts
-- or none).
ALTER TABLE "swipe_flashes" ADD CONSTRAINT "swipe_flashes_place_shape" CHECK (
  (place_key IS NULL OR (place_name IS NOT NULL AND place_lat IS NOT NULL AND place_lon IS NOT NULL))
  AND (place_key IS NOT NULL OR (place_kind IS NULL AND place_lat IS NULL AND place_lon IS NULL))
  AND (
    (place_name IS NOT NULL
      AND place_x IS NOT NULL AND place_y IS NOT NULL AND place_w IS NOT NULL
      AND place_h IS NOT NULL AND place_rot IS NOT NULL)
    OR (place_name IS NULL
      AND place_x IS NULL AND place_y IS NULL AND place_w IS NULL
      AND place_h IS NULL AND place_rot IS NULL)
  )
);

-- Why a trigger and not code: the place lives exactly as long as the Flash's file. The file is let go
-- in about ten places (the author's delete, the archive's deletes, the end, the team's removals, a
-- released hold), and a place left behind after its file is data kept for nothing. One trigger on
-- the one event, `storage_key` going from set to null, clears every `place_*` column in the same
-- statement, so no present or future path, in code or in SQL, can forget it. A later migration that
-- adds a column to the place must add it here too (the Cruising spot's `cruising_spot_id` will).
CREATE FUNCTION swipe_flashes_clear_place() RETURNS trigger AS $$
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
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER swipe_flashes_clear_place
  BEFORE UPDATE OF storage_key ON "swipe_flashes"
  FOR EACH ROW
  WHEN (OLD.storage_key IS NOT NULL AND NEW.storage_key IS NULL)
  EXECUTE FUNCTION swipe_flashes_clear_place();
