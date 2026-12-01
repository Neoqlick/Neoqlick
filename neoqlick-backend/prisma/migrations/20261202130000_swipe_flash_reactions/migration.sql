-- The reactions to a Flash (design flash-v3, 2 and 3.3). A new enum and a new table and nothing
-- else: no existing table, row or column is touched, and the previous API, which does not know
-- them, ignores them. No creation time on purpose. The rows go when the Flash ends (the cleanup
-- phase of expireFlashes), when the pair is blocked, or with either account (both foreign keys
-- cascade).
-- CreateEnum
CREATE TYPE "SwipeFlashReactionKind" AS ENUM ('HEART', 'FIRE', 'EYES', 'WOW', 'LAUGH', 'CLAP');

-- CreateTable
CREATE TABLE "swipe_flash_reactions" (
    "flash_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "SwipeFlashReactionKind" NOT NULL,

    CONSTRAINT "swipe_flash_reactions_pkey" PRIMARY KEY ("flash_id","user_id")
);

-- CreateIndex
CREATE INDEX "swipe_flash_reactions_user_id_idx" ON "swipe_flash_reactions"("user_id");

-- AddForeignKey
ALTER TABLE "swipe_flash_reactions" ADD CONSTRAINT "swipe_flash_reactions_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flash_reactions" ADD CONSTRAINT "swipe_flash_reactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
