-- One refused-image rule for photos, Flashes and highlights (design flash-v3, 14.1).
-- A photo its owner deleted while it was LIVE and the team keeps is marked, so that the image
-- is accepted again while nothing but a case that never hid is about it. Every older row is
-- false and keeps refusing. A constant default: no rewrite of the table, and the previous API,
-- which never writes the column, keeps inserting.
-- The two indexes by photo serve the reads of that rule (open cases about a photo, and the SetNull
-- of its foreign key), which had none.
ALTER TABLE "swipe_photos" ADD COLUMN "deleted_live" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "swipe_reports_photo_id_idx" ON "swipe_reports"("photo_id");
CREATE INDEX "swipe_takedowns_photo_id_idx" ON "swipe_takedowns"("photo_id");
