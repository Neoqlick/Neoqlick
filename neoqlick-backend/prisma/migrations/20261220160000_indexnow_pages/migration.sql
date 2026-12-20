-- CreateTable
CREATE TABLE "indexnow_pages" (
    "path" VARCHAR(300) NOT NULL,
    "modified" VARCHAR(10) NOT NULL,
    "listed" BOOLEAN NOT NULL,
    "queued_at" TIMESTAMPTZ(3),

    CONSTRAINT "indexnow_pages_pkey" PRIMARY KEY ("path")
);

-- CreateIndex
CREATE INDEX "indexnow_pages_queued_at_idx" ON "indexnow_pages"("queued_at");
