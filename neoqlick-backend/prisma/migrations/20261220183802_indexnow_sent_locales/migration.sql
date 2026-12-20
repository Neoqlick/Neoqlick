-- AlterTable
ALTER TABLE "indexnow_pages" ADD COLUMN     "owed_locales" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "indexnow_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "locales" TEXT[],

    CONSTRAINT "indexnow_state_pkey" PRIMARY KEY ("id")
);
