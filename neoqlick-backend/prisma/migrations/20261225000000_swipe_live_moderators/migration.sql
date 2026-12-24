-- A moderator named by the host for one Live: a timestamp on the attendance row, null when not named.
ALTER TABLE "swipe_live_attendance" ADD COLUMN "moderator_at" TIMESTAMPTZ(3);
