-- CreateEnum
CREATE TYPE "LinkApp" AS ENUM ('CRUISING', 'SWIPE');

-- CreateTable
CREATE TABLE "adult_link_settings" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "app" "LinkApp" NOT NULL,
    "enabled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "text_version" VARCHAR(20) NOT NULL,

    CONSTRAINT "adult_link_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "adult_link_settings_user_id_app_key" ON "adult_link_settings"("user_id", "app");

-- AddForeignKey
ALTER TABLE "adult_link_settings" ADD CONSTRAINT "adult_link_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
