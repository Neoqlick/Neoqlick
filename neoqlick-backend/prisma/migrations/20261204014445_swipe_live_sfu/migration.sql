-- CreateEnum
CREATE TYPE "SwipeLiveSfuPhase" AS ENUM ('STARTING', 'ON_AIR', 'HOST_AWAY');

-- CreateEnum
CREATE TYPE "SwipeLiveRole" AS ENUM ('VIEWER', 'GUEST', 'MODERATOR');

-- AlterTable
ALTER TABLE "swipe_live_streams" ADD COLUMN     "host_identity" VARCHAR(64),
ADD COLUMN     "sfu_event_at" TIMESTAMPTZ(3),
ADD COLUMN     "sfu_phase" "SwipeLiveSfuPhase",
ADD COLUMN     "sfu_phase_at" TIMESTAMPTZ(3),
ADD COLUMN     "sfu_room" VARCHAR(64),
ADD COLUMN     "sfu_sid" VARCHAR(64),
ADD COLUMN     "sfu_sid_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "swipe_live_attendance" (
    "stream_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "SwipeLiveRole" NOT NULL DEFAULT 'VIEWER',
    "identity" VARCHAR(64) NOT NULL,
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "connected" BOOLEAN NOT NULL DEFAULT false,
    "kicked_at" TIMESTAMPTZ(3),
    "event_at" TIMESTAMPTZ(3),

    CONSTRAINT "swipe_live_attendance_pkey" PRIMARY KEY ("stream_id","user_id")
);

-- CreateTable
CREATE TABLE "swipe_live_sfu_events" (
    "id" VARCHAR(64) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_live_sfu_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "swipe_live_attendance_user_id_idx" ON "swipe_live_attendance"("user_id");

-- CreateIndex
CREATE INDEX "swipe_live_attendance_stream_id_connected_idx" ON "swipe_live_attendance"("stream_id", "connected");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_live_attendance_stream_id_identity_key" ON "swipe_live_attendance"("stream_id", "identity");

-- CreateIndex
CREATE INDEX "swipe_live_sfu_events_received_at_idx" ON "swipe_live_sfu_events"("received_at");

-- AddForeignKey
ALTER TABLE "swipe_live_attendance" ADD CONSTRAINT "swipe_live_attendance_stream_id_fkey" FOREIGN KEY ("stream_id") REFERENCES "swipe_live_streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_live_attendance" ADD CONSTRAINT "swipe_live_attendance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
