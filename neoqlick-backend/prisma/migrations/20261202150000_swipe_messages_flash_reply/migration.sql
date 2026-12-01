-- The reply to a Flash (design flash-v3, 2 and 3.3): a chat message may say which Flash it answers.
-- Two new columns and one index, nothing else: no row is written or removed. `flash_id` is null on
-- every row that exists and goes back to null (ON DELETE SET NULL) when the Flash row is deleted;
-- `flash_reply` stays true then, so the chat still says "Reply to a Flash". The previous API
-- ignores both columns. The index serves the SET NULL of a Flash's deletion.
-- AlterTable
ALTER TABLE "swipe_messages" ADD COLUMN "flash_id" UUID,
ADD COLUMN "flash_reply" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "swipe_messages_flash_id_idx" ON "swipe_messages"("flash_id");

-- AddForeignKey
ALTER TABLE "swipe_messages" ADD CONSTRAINT "swipe_messages_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
