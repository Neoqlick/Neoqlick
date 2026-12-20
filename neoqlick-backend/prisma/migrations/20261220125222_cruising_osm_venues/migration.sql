-- CreateEnum
CREATE TYPE "CruisingOsmElement" AS ENUM ('NODE', 'WAY', 'RELATION');

-- CreateEnum
CREATE TYPE "CruisingOsmState" AS ENUM ('LINKED', 'DUPLICATE', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CruisingOsmOrigin" AS ENUM ('CREATED', 'MERGED');

-- CreateEnum
CREATE TYPE "CruisingOsmChange" AS ENUM ('NONE', 'CHANGED', 'GONE', 'NO_LONGER_QUALIFIES');

-- CreateEnum
CREATE TYPE "CruisingOsmRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'UNCHANGED', 'FAILED');

-- CreateTable
CREATE TABLE "cruising_osm_venues" (
    "id" UUID NOT NULL,
    "osm_type" "CruisingOsmElement" NOT NULL,
    "osm_id" BIGINT NOT NULL,
    "osm_version" INTEGER NOT NULL,
    "osm_edited_at" TIMESTAMPTZ(3) NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "lat" DECIMAL(8,5) NOT NULL,
    "lng" DECIMAL(8,5) NOT NULL,
    "tags" JSONB NOT NULL,
    "state" "CruisingOsmState" NOT NULL,
    "origin" "CruisingOsmOrigin" NOT NULL DEFAULT 'CREATED',
    "osm_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "anchor_lat" DECIMAL(8,5),
    "anchor_lng" DECIMAL(8,5),
    "spot_id" UUID,
    "duplicate_of_spot_id" UUID,
    "applied_hash" VARCHAR(64),
    "change" "CruisingOsmChange" NOT NULL DEFAULT 'NONE',
    "incoming_tags" JSONB,
    "incoming_version" INTEGER,
    "incoming_lat" DECIMAL(8,5),
    "incoming_lng" DECIMAL(8,5),
    "needs_city" BOOLEAN NOT NULL DEFAULT false,
    "near_school" BOOLEAN NOT NULL DEFAULT false,
    "website_hidden" BOOLEAN NOT NULL DEFAULT false,
    "first_run_id" UUID NOT NULL,
    "last_seen_run_id" UUID NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_osm_venues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_osm_import_runs" (
    "id" UUID NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "status" "CruisingOsmRunStatus" NOT NULL DEFAULT 'QUEUED',
    "started_by_id" UUID,
    "queued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "extract_at" TIMESTAMPTZ(3),
    "summary" JSONB,
    "error" VARCHAR(40),

    CONSTRAINT "cruising_osm_import_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cruising_osm_venues_spot_id_key" ON "cruising_osm_venues"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_osm_venues_country_code_state_idx" ON "cruising_osm_venues"("country_code", "state");

-- CreateIndex
CREATE INDEX "cruising_osm_venues_change_idx" ON "cruising_osm_venues"("change");

-- CreateIndex
CREATE INDEX "cruising_osm_venues_duplicate_of_spot_id_idx" ON "cruising_osm_venues"("duplicate_of_spot_id");

-- CreateIndex
CREATE INDEX "cruising_osm_venues_lat_lng_idx" ON "cruising_osm_venues"("lat", "lng");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_osm_venues_osm_type_osm_id_key" ON "cruising_osm_venues"("osm_type", "osm_id");

-- CreateIndex
CREATE INDEX "cruising_osm_import_runs_country_code_status_finished_at_idx" ON "cruising_osm_import_runs"("country_code", "status", "finished_at");

-- One run at a time: at most one row is queued or running (the API maps the violation to 409)
CREATE UNIQUE INDEX "cruising_osm_import_runs_one_active_idx" ON "cruising_osm_import_runs" ((true)) WHERE "status" IN ('QUEUED', 'RUNNING');

-- AddForeignKey
ALTER TABLE "cruising_osm_venues" ADD CONSTRAINT "cruising_osm_venues_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_osm_venues" ADD CONSTRAINT "cruising_osm_venues_duplicate_of_spot_id_fkey" FOREIGN KEY ("duplicate_of_spot_id") REFERENCES "cruising_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
