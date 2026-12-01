-- One refused-image rule for photos, Flashes and highlights (design flash-v3, 14.1).
-- A photo its owner deleted while it was LIVE and the team keeps is marked, so that the image
-- is accepted again while nothing but a case that never hid is about it. Every older row is
-- false and keeps refusing. A constant default: no rewrite of the table, and the previous API,
-- which never writes the column, keeps inserting.
ALTER TABLE "swipe_photos" ADD COLUMN "deleted_live" BOOLEAN NOT NULL DEFAULT false;
