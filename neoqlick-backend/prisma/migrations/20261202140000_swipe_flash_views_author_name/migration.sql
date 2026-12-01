-- The name a viewer saw on the author when the file was last served (design flash-v3, 15): a block
-- they make from the Flash keeps it, whatever the author has called themselves since. One new
-- nullable column and nothing else; null on a row served before it, and the previous API ignores it.
-- It goes with the row when the Flash ends or an account goes, and is never exported.
-- AlterTable
ALTER TABLE "swipe_flash_views" ADD COLUMN "author_name" VARCHAR(30);
