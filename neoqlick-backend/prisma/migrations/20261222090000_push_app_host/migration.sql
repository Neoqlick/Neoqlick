-- The app host has one service worker for the three apps, so its devices receive all of them.
-- With a default, the previous API keeps inserting and reading devices as it did.
-- AlterTable
ALTER TABLE "push_subscriptions" ADD COLUMN     "app_host" BOOLEAN NOT NULL DEFAULT false;
