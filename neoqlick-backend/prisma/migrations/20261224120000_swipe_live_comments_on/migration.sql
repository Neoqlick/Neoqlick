-- The host can close the comments of a Live. With a default, the previous API keeps inserting rows
-- as it did, and every Live already there has its comments open, as before.
-- AlterTable
ALTER TABLE "swipe_live_streams" ADD COLUMN     "comments_on" BOOLEAN NOT NULL DEFAULT true;
