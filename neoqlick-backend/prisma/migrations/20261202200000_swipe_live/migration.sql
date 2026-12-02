-- Add LIVE support to Swipe social enums, SwipeLiveStream table, and Live report snapshots.
ALTER TYPE "SwipeSocialFeature" ADD VALUE IF NOT EXISTS 'LIVE';
ALTER TYPE "SwipeReportAbout" ADD VALUE IF NOT EXISTS 'LIVE';
ALTER TYPE "SwipeModerationNoticeKind" ADD VALUE IF NOT EXISTS 'LIVE_ENDED';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SwipeLiveStatus') THEN
    CREATE TYPE "SwipeLiveStatus" AS ENUM ('LIVE', 'ENDED', 'ENDED_BY_TEAM');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "swipe_live_streams" (
  "id" UUID NOT NULL,
  "host_id" UUID NOT NULL,
  "title" VARCHAR(80) NOT NULL,
  "audience" "SwipeFlashAudience" NOT NULL DEFAULT 'DECK',
  "status" "SwipeLiveStatus" NOT NULL DEFAULT 'LIVE',
  "viewer_count" INTEGER NOT NULL DEFAULT 0,
  "peak_viewers" INTEGER NOT NULL DEFAULT 0,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMPTZ(3),
  "end_reason" VARCHAR(300),
  "reviewed_at" TIMESTAMPTZ(3),
  CONSTRAINT "swipe_live_streams_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "swipe_live_streams_host_id_fkey"
    FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "swipe_live_streams_status_started_at_idx"
  ON "swipe_live_streams"("status", "started_at");

CREATE INDEX IF NOT EXISTS "swipe_live_streams_host_id_status_idx"
  ON "swipe_live_streams"("host_id", "status");

ALTER TABLE "swipe_reports" ADD COLUMN IF NOT EXISTS "live_snapshot" JSONB;
