-- When the host's matches were told a Live started. Nullable with no default: the previous API never
-- writes it, so it keeps inserting rows as it did.
-- AlterTable
ALTER TABLE "swipe_live_streams" ADD COLUMN     "start_notified_at" TIMESTAMPTZ(3);

-- A Live already on air at the deploy started before this feature: its matches are not told late.
UPDATE "swipe_live_streams" SET "start_notified_at" = "started_at" WHERE "status" = 'LIVE';
