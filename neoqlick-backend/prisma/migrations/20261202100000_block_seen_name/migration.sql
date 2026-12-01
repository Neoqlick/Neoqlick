-- The rows written by the release of `name_at_block` kept each app's own name. They keep now, as
-- every new one, the name of the app where the block was made: the one its maker saw (architecture
-- 7). Rows from before that release (null) and the source app's own row do not change. Idempotent.
UPDATE "cruising_blocks" t
SET "name_at_block" = CASE t."source_app" WHEN 'SWIPE' THEN s."name_at_block" ELSE v."name_at_block" END
FROM "swipe_blocks" s, "videochat_blocks" v
WHERE t."source_app" IN ('SWIPE', 'VIDEOCHAT')
  AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND v."blocker_id" = t."blocker_id" AND v."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL AND v."name_at_block" IS NOT NULL;

UPDATE "swipe_blocks" t
SET "name_at_block" = CASE t."source_app" WHEN 'CRUISING' THEN c."name_at_block" ELSE v."name_at_block" END
FROM "cruising_blocks" c, "videochat_blocks" v
WHERE t."source_app" IN ('CRUISING', 'VIDEOCHAT')
  AND c."blocker_id" = t."blocker_id" AND c."blocked_id" = t."blocked_id"
  AND v."blocker_id" = t."blocker_id" AND v."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND c."name_at_block" IS NOT NULL AND v."name_at_block" IS NOT NULL;

UPDATE "videochat_blocks" t
SET "name_at_block" = CASE t."source_app" WHEN 'CRUISING' THEN c."name_at_block" ELSE s."name_at_block" END
FROM "cruising_blocks" c, "swipe_blocks" s
WHERE t."source_app" IN ('CRUISING', 'SWIPE')
  AND c."blocker_id" = t."blocker_id" AND c."blocked_id" = t."blocked_id"
  AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND c."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;
