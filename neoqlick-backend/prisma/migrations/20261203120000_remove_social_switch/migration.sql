-- Swipe's social feature switch is gone (architecture decision 42): Flash, Now and Live are on for
-- everyone who entered Swipe, and every city on Now's list is open. Production held every feature
-- and every city at EVERYONE and had no invitation, so nothing a member sees changes.
DROP TABLE "swipe_social_invites";
DROP TABLE "swipe_social_switches";
ALTER TABLE "swipe_now_cities" DROP COLUMN "stage";
DROP TYPE "SwipeSocialStage";
DROP TYPE "SwipeSocialFeature";
