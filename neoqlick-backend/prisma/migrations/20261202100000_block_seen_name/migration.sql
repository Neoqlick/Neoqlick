-- The rows written by the release of `name_at_block` kept each app's own name. They keep now, as
-- every new one, the name of the app where the block was made: the one its maker saw (architecture
-- 7). Rows from before that release (null) and the source app's own row do not change. Idempotent.
UPDATE "cruising_blocks" t SET "name_at_block" = s."name_at_block" FROM "swipe_blocks" s
WHERE t."source_app" = 'SWIPE' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;

UPDATE "cruising_blocks" t SET "name_at_block" = s."name_at_block" FROM "videochat_blocks" s
WHERE t."source_app" = 'VIDEOCHAT' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;

UPDATE "swipe_blocks" t SET "name_at_block" = s."name_at_block" FROM "cruising_blocks" s
WHERE t."source_app" = 'CRUISING' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;

UPDATE "swipe_blocks" t SET "name_at_block" = s."name_at_block" FROM "videochat_blocks" s
WHERE t."source_app" = 'VIDEOCHAT' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;

UPDATE "videochat_blocks" t SET "name_at_block" = s."name_at_block" FROM "cruising_blocks" s
WHERE t."source_app" = 'CRUISING' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;

UPDATE "videochat_blocks" t SET "name_at_block" = s."name_at_block" FROM "swipe_blocks" s
WHERE t."source_app" = 'SWIPE' AND s."blocker_id" = t."blocker_id" AND s."blocked_id" = t."blocked_id"
  AND t."name_at_block" IS NOT NULL AND s."name_at_block" IS NOT NULL;
