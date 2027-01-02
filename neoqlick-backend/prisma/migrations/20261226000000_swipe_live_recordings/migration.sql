-- The recordings of Lives: a flag on the stream and one table with no foreign keys. Additive: the
-- previous API never reads or writes either, and nothing records until a page asks.
CREATE TYPE "SwipeLiveRecordingStatus" AS ENUM ('RECORDING', 'JOINING', 'READY');

ALTER TABLE "swipe_live_streams" ADD COLUMN "recording" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "swipe_live_recordings" (
    "id" UUID NOT NULL,
    "stream_id" UUID NOT NULL,
    "host_id" UUID,
    "status" "SwipeLiveRecordingStatus" NOT NULL DEFAULT 'RECORDING',
    "egress_asked_at" TIMESTAMPTZ(3),
    "asks" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "duration_s" INTEGER,
    "size_bytes" BIGINT,
    "expires_at" TIMESTAMPTZ(3),
    "held_at" TIMESTAMPTZ(3),

    CONSTRAINT "swipe_live_recordings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "swipe_live_recordings_stream_id_key" ON "swipe_live_recordings"("stream_id");
CREATE INDEX "swipe_live_recordings_status_created_at_idx" ON "swipe_live_recordings"("status", "created_at");
CREATE INDEX "swipe_live_recordings_host_id_created_at_idx" ON "swipe_live_recordings"("host_id", "created_at");
CREATE INDEX "swipe_live_recordings_held_at_idx" ON "swipe_live_recordings"("held_at");
