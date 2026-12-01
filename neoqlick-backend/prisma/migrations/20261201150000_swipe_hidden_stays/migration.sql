-- AlterTable
ALTER TABLE "swipe_photos" ADD COLUMN     "deleted_at" TIMESTAMPTZ(3),
ADD COLUMN     "hidden_by_team" BOOLEAN NOT NULL DEFAULT false;

-- backfill:begin
-- A photo that is HIDDEN with no open report and no open removal request about it has nothing that
-- would bring it back: it stays hidden until the team publishes it, so nothing reappears by itself.
UPDATE "swipe_photos" AS p
SET "hidden_by_team" = true
WHERE p."status" = 'HIDDEN'
  AND NOT EXISTS (SELECT 1 FROM "swipe_reports" r WHERE r."photo_id" = p."id" AND r."status" = 'OPEN')
  AND NOT EXISTS (SELECT 1 FROM "swipe_takedowns" t WHERE t."photo_id" = p."id" AND t."status" = 'OPEN');
-- backfill:end

-- hide:begin
-- The publishing of the previous API did not look at cases: a LIVE photo with an open MINOR or
-- NON_CONSENSUAL report, or an open removal request, is hidden again (by its case, not by the team).
UPDATE "swipe_photos" AS p
SET "status" = 'HIDDEN'
WHERE p."status" = 'LIVE'
  AND (
    EXISTS (
      SELECT 1 FROM "swipe_reports" r
      WHERE r."photo_id" = p."id" AND r."status" = 'OPEN' AND r."reason" IN ('MINOR', 'NON_CONSENSUAL')
    )
    OR EXISTS (SELECT 1 FROM "swipe_takedowns" t WHERE t."photo_id" = p."id" AND t."status" = 'OPEN')
  );
-- hide:end
