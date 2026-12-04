-- AlterTable
ALTER TABLE "swipe_flashes" ADD COLUMN     "archived_at" TIMESTAMPTZ(3),
ADD COLUMN     "file_bytes" INTEGER;

-- AlterTable
ALTER TABLE "swipe_profiles" ADD COLUMN     "keep_archive" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "swipe_highlights" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "title" VARCHAR(24) NOT NULL,
    "cover_flash_id" UUID,
    "cover_key" TEXT,
    "cover_bytes" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    "hidden_by_team" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_highlights_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_highlight_items" (
    "highlight_id" UUID NOT NULL,
    "flash_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "swipe_highlight_items_pkey" PRIMARY KEY ("highlight_id","flash_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "swipe_highlights_cover_key_key" ON "swipe_highlights"("cover_key");

-- CreateIndex
CREATE INDEX "swipe_highlights_owner_id_position_idx" ON "swipe_highlights"("owner_id", "position");

-- CreateIndex
CREATE INDEX "swipe_highlights_cover_flash_id_idx" ON "swipe_highlights"("cover_flash_id");

-- CreateIndex
CREATE INDEX "swipe_highlight_items_flash_id_idx" ON "swipe_highlight_items"("flash_id");

-- CreateIndex
CREATE INDEX "swipe_flashes_owner_id_archived_at_idx" ON "swipe_flashes"("owner_id", "archived_at");

-- AddForeignKey
ALTER TABLE "swipe_highlights" ADD CONSTRAINT "swipe_highlights_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_highlights" ADD CONSTRAINT "swipe_highlights_cover_flash_id_fkey" FOREIGN KEY ("cover_flash_id") REFERENCES "swipe_flashes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_highlight_items" ADD CONSTRAINT "swipe_highlight_items_highlight_id_fkey" FOREIGN KEY ("highlight_id") REFERENCES "swipe_highlights"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_highlight_items" ADD CONSTRAINT "swipe_highlight_items_flash_id_fkey" FOREIGN KEY ("flash_id") REFERENCES "swipe_flashes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
