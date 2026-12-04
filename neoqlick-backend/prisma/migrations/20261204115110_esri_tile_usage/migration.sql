-- CreateTable
CREATE TABLE "esri_tile_usage" (
    "period" VARCHAR(10) NOT NULL,
    "tiles" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "esri_tile_usage_pkey" PRIMARY KEY ("period")
);
