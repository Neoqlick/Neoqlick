-- Uses the values the previous migration added. A photo has a file unless it is a video still being
-- converted, or one that failed: no other row can lose its file by mistake. The index serves the count
-- of profile videos on the server.
ALTER TABLE "swipe_photos"
  ADD CONSTRAINT "swipe_photos_storage_key_check"
  CHECK ("storage_key" IS NOT NULL OR "status" IN ('PROCESSING', 'FAILED'));

CREATE INDEX "swipe_photos_kind_status_idx" ON "swipe_photos"("kind", "status");
