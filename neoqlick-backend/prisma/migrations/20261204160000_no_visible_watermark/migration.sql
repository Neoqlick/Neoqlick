-- Nothing is burned into new media any more.
-- Swipe's Flashes stop defaulting to "watermarked"; existing rows keep their value.
ALTER TABLE "swipe_flashes" ALTER COLUMN "watermarked" SET DEFAULT false;

-- Cruising had no flag. Every item that has a file (LIVE or HIDDEN: photos, and the posters of
-- videos) was burned; PROCESSING and FAILED items have none and stay false, as do new items.
ALTER TABLE "cruising_media" ADD COLUMN "watermarked" BOOLEAN NOT NULL DEFAULT false;
-- backfill:begin
UPDATE "cruising_media" SET "watermarked" = true WHERE "status" IN ('LIVE', 'HIDDEN');
-- backfill:end
