-- Every Live runs on the SFU: the browser-to-browser one is gone from the API, so no row may be
-- without its room (nothing would ever end it). One still on air, if any, was opened by a page from
-- before the change: it ends here. The rooms of the ended ones are only their id, as everywhere.
UPDATE "swipe_live_streams"
SET "status" = 'ENDED', "ended_at" = now(), "end_reason" = 'host-left', "viewer_count" = 0
WHERE "sfu_room" IS NULL AND "status" = 'LIVE';

UPDATE "swipe_live_streams" SET "sfu_room" = "id"::text WHERE "sfu_room" IS NULL;

ALTER TABLE "swipe_live_streams" ALTER COLUMN "sfu_room" SET NOT NULL;
