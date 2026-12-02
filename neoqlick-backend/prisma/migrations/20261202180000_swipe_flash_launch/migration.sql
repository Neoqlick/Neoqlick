-- Launch Swipe Flash to everyone once confirmed by SWIPE_SOCIAL_LAUNCH_OK.
INSERT INTO "swipe_social_switches" ("feature", "stage", "updated_at")
VALUES ('FLASH', 'EVERYONE', NOW())
ON CONFLICT ("feature") DO UPDATE
SET "stage" = 'EVERYONE',
    "updated_at" = NOW();
