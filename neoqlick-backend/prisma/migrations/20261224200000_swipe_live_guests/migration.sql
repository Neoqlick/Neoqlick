-- A turn of a viewer on camera next to the host in a Live: who and when. The previous API never
-- reads or writes it, so the deploy needs no other order.

-- CreateEnum
CREATE TYPE "SwipeLiveGuestCause" AS ENUM ('LEFT', 'OFF', 'BLOCKED', 'STANDING', 'REMOVED', 'GONE', 'REFUSED', 'ENDED');

-- CreateTable
CREATE TABLE "swipe_live_guests" (
    "id" UUID NOT NULL,
    "stream_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "slot" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "end_cause" "SwipeLiveGuestCause",

    CONSTRAINT "swipe_live_guests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "swipe_live_guests_stream_id_ended_at_idx" ON "swipe_live_guests"("stream_id", "ended_at");

-- CreateIndex
CREATE INDEX "swipe_live_guests_user_id_idx" ON "swipe_live_guests"("user_id");

-- AddForeignKey
ALTER TABLE "swipe_live_guests" ADD CONSTRAINT "swipe_live_guests_stream_id_fkey" FOREIGN KEY ("stream_id") REFERENCES "swipe_live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_live_guests" ADD CONSTRAINT "swipe_live_guests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One open turn per person and one per slot in a Live (a second one is a race the lock lost), and a
-- turn is open exactly while it has no cause.
CREATE UNIQUE INDEX "swipe_live_guests_open_user_idx" ON "swipe_live_guests"("stream_id", "user_id") WHERE "ended_at" IS NULL;
CREATE UNIQUE INDEX "swipe_live_guests_open_slot_idx" ON "swipe_live_guests"("stream_id", "slot") WHERE "ended_at" IS NULL;
ALTER TABLE "swipe_live_guests" ADD CONSTRAINT "swipe_live_guests_slot_check" CHECK ("slot" >= 1);
ALTER TABLE "swipe_live_guests" ADD CONSTRAINT "swipe_live_guests_cause_check" CHECK (("ended_at" IS NULL) = ("end_cause" IS NULL));
