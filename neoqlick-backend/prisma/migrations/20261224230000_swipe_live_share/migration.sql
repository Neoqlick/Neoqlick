-- A chat message that shares a Live: which Live (null once its row is gone) and whether the message
-- is a share at all (stays true after the row is gone). The previous API never reads or writes them,
-- so the deploy needs no other order.

-- AlterTable
ALTER TABLE "swipe_messages" ADD COLUMN "live_id" UUID,
ADD COLUMN "live_share" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "swipe_messages_live_id_idx" ON "swipe_messages"("live_id");

-- AddForeignKey
ALTER TABLE "swipe_messages" ADD CONSTRAINT "swipe_messages_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "swipe_live_streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
