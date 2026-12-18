-- CreateEnum
CREATE TYPE "SfuSeatKind" AS ENUM ('VIDEOCHAT', 'LIVE_VIEWER', 'LIVE_PUBLISHER');

-- CreateTable
CREATE TABLE "sfu_seats" (
    "id" UUID NOT NULL,
    "room" VARCHAR(64) NOT NULL,
    "identity" VARCHAR(64) NOT NULL,
    "kind" "SfuSeatKind" NOT NULL,
    "units" INTEGER NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "joined_at" TIMESTAMPTZ(3),
    "released_at" TIMESTAMPTZ(3),

    CONSTRAINT "sfu_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sfu_revocations" (
    "id" UUID NOT NULL,
    "room" VARCHAR(64) NOT NULL,
    "identity" VARCHAR(64) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sfu_revocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sfu_seats_expires_at_idx" ON "sfu_seats"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "sfu_seats_room_identity_key" ON "sfu_seats"("room", "identity");

-- CreateIndex
CREATE INDEX "sfu_revocations_expires_at_idx" ON "sfu_revocations"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "sfu_revocations_room_identity_key" ON "sfu_revocations"("room", "identity");
