-- Seed LIVE social switch to EVERYONE (separate transaction from ALTER TYPE ADD VALUE).
INSERT INTO "swipe_social_switches" ("feature", "stage", "updated_at")
VALUES ('LIVE', 'EVERYONE', NOW())
ON CONFLICT ("feature") DO UPDATE
SET "stage" = 'EVERYONE',
    "updated_at" = NOW();
