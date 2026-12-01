-- Flashes whose file is still on disk: what `expireFlashes` and `flashCatchUp` look for every few
-- minutes. A partial index, so it holds only the few rows that still have a file. Prisma's schema
-- cannot express it; it is created here and `prisma migrate dev` leaves it alone.
CREATE INDEX "swipe_flashes_file_idx" ON "swipe_flashes" ("status", "created_at") WHERE "storage_key" IS NOT NULL;
