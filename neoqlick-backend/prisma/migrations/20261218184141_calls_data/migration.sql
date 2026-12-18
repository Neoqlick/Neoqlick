-- CreateEnum
CREATE TYPE "AdultCallEnd" AS ENUM ('DECLINED', 'CANCELLED', 'MISSED', 'NOT_RUNG', 'BLOCKED', 'SUSPENDED', 'HANGUP', 'DROPPED', 'LIMIT', 'FAILED');

-- CreateEnum
CREATE TYPE "AdultCallState" AS ENUM ('RINGING', 'ACTIVE', 'ENDED');

-- CreateEnum
CREATE TYPE "AdultCallSide" AS ENUM ('CALLER', 'CALLEE', 'SYSTEM');

-- AlterEnum
ALTER TYPE "SfuSeatKind" ADD VALUE 'CALL';

-- AlterTable
ALTER TABLE "cruising_profiles" ADD COLUMN     "calls_on" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "cruising_reports" ADD COLUMN     "call_id" UUID,
ADD COLUMN     "call_info" JSONB;

-- AlterTable
ALTER TABLE "swipe_profiles" ADD COLUMN     "calls_on" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "swipe_reports" ADD COLUMN     "call_id" UUID,
ADD COLUMN     "call_info" JSONB;

-- CreateTable
CREATE TABLE "adult_calls" (
    "id" UUID NOT NULL,
    "app" "AdultApp" NOT NULL,
    "caller_id" UUID NOT NULL,
    "callee_id" UUID NOT NULL,
    "tie_id" UUID NOT NULL,
    "state" "AdultCallState" NOT NULL DEFAULT 'RINGING',
    "end_reason" "AdultCallEnd",
    "ended_by" "AdultCallSide",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ring_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "answered_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "caller_closed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "adult_calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "adult_calls_callee_id_state_idx" ON "adult_calls"("callee_id", "state");

-- CreateIndex
CREATE INDEX "adult_calls_caller_id_state_idx" ON "adult_calls"("caller_id", "state");

-- CreateIndex
CREATE INDEX "adult_calls_caller_id_created_at_idx" ON "adult_calls"("caller_id", "created_at");

-- CreateIndex
CREATE INDEX "adult_calls_callee_id_created_at_idx" ON "adult_calls"("callee_id", "created_at");

-- CreateIndex
CREATE INDEX "adult_calls_expires_at_idx" ON "adult_calls"("expires_at");

-- AddForeignKey
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_caller_id_fkey" FOREIGN KEY ("caller_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_callee_id_fkey" FOREIGN KEY ("callee_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The rules Prisma cannot express. A call is between two people of Swipe or Cruising; the log is
-- kept at most 30 days (the API sets `expires_at` to `created_at` + 30 days); an ended call has a
-- reason, an end time and who ended it, and an open one has none of them; a running call has been
-- answered.
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_app_check" CHECK ("app" IN ('SWIPE', 'CRUISING'));
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_parties_check" CHECK ("caller_id" <> "callee_id");
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_retention_check" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '720 hours');
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_ended_check" CHECK (
  ("state" = 'ENDED') = ("end_reason" IS NOT NULL)
  AND ("state" = 'ENDED') = ("ended_at" IS NOT NULL)
  AND ("state" = 'ENDED') = ("ended_by" IS NOT NULL)
);
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_active_check" CHECK ("state" <> 'ACTIVE' OR "answered_at" IS NOT NULL);
ALTER TABLE "adult_calls" ADD CONSTRAINT "adult_calls_ring_check" CHECK ("ring_expires_at" > "created_at");
