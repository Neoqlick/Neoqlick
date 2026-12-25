-- The summary a host reads when their Live ends: four numbers, no person. The previous API never
-- reads or writes them, so the deploy needs no other order.
ALTER TABLE "swipe_live_streams"
  ADD COLUMN "watchers" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "hearts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "comments" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "new_matches" INTEGER NOT NULL DEFAULT 0;
