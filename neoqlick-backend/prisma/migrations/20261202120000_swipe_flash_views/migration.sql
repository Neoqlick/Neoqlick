-- Who opened which Flash (design flash-v3, 2 and 3.2). A new table and nothing else: no existing
-- table, row or column is touched, and the previous API, which does not know it, ignores it.
-- No creation time on purpose. The rows go when the Flash ends (the cleanup phase of expireFlashes)
-- or with either account (both foreign keys cascade).
-- CreateTable
CREATE TABLE "swipe_flash_views" (
    "flash_id" UUID NOT NULL,
    "viewer_id" UUID NOT NULL,
    "token_hash" VARCHAR(64),
    "token_expires_at" TIMESTAMPTZ(3),
    "served_at" TIMESTAMPTZ(3),
    "listed" BOOLEAN NOT NULL DEFAULT false,
    "viewer_name" VARCHAR(30),
    "reported_at" TIMESTAMPTZ(3),

    CONSTRAINT "swipe_flash_views_pkey" PRIMARY KEY ("flash_id","viewer_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "swipe_flash_views_token_hash_key" ON "swipe_flash_views"("token_hash");

-- CreateIndex
CREATE INDEX "swipe_flash_views_viewer_id_idx" ON "swipe_flash_views"("viewer_id");

-- AddForeignKey
ALTER TABLE "swipe_flash_views" ADD CONSTRAINT "swipe_flash_views_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_flash_views" ADD CONSTRAINT "swipe_flash_views_viewer_id_fkey" FOREIGN KEY ("viewer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

