-- CreateEnum
CREATE TYPE "AdultVerificationMethod" AS ENUM ('PAPER', 'BODY');

-- CreateEnum
CREATE TYPE "AdultQuarantineState" AS ENUM ('DECISION_HOLD', 'MOVING', 'QUARANTINED');

-- AlterTable
ALTER TABLE "adult_verifications" ADD COLUMN     "access_until" TIMESTAMPTZ(3),
ADD COLUMN     "consent_version" VARCHAR(40),
ADD COLUMN     "method" "AdultVerificationMethod",
ADD COLUMN     "opened_at" TIMESTAMPTZ(3),
ADD COLUMN     "photo_hash" VARCHAR(16);

-- CreateTable
CREATE TABLE "adult_quarantine" (
    "id" UUID NOT NULL,
    "state" "AdultQuarantineState" NOT NULL,
    "file_key" TEXT NOT NULL,
    "photo_hash" VARCHAR(16),
    "user_id" UUID NOT NULL,
    "email_hash" TEXT,
    "source_app" "AdultApp",
    "decided_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delete_after" TIMESTAMPTZ(3) NOT NULL,
    "suspended_at" TIMESTAMPTZ(3),
    "reported_at" TIMESTAMPTZ(3),
    "authority_ref" VARCHAR(200),
    "hold_until" TIMESTAMPTZ(3),

    CONSTRAINT "adult_quarantine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "adult_quarantine_file_key_key" ON "adult_quarantine"("file_key");

-- CreateIndex
CREATE INDEX "adult_quarantine_state_delete_after_idx" ON "adult_quarantine"("state", "delete_after");

-- CreateIndex
CREATE INDEX "adult_quarantine_user_id_idx" ON "adult_quarantine"("user_id");

-- Verifications made with the paper method: the photo is a person holding a paper.
UPDATE "adult_verifications" SET "method" = 'PAPER' WHERE "status" IN ('PENDING', 'APPROVED');
