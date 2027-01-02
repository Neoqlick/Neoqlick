-- The cards of the Lives to come and the people who asked to be reminded. The previous API never
-- reads or writes either table, so the deploy needs no other order.

-- CreateTable
CREATE TABLE "swipe_live_schedules" (
    "id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "title" VARCHAR(80) NOT NULL DEFAULT '',
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "live_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_live_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_live_reminders" (
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_live_reminders_pkey" PRIMARY KEY ("schedule_id", "user_id")
);

-- CreateIndex
CREATE INDEX "swipe_live_schedules_starts_at_id_idx" ON "swipe_live_schedules"("starts_at", "id");

-- The host's upcoming cards: the claim and the lists read only those that are not linked.
CREATE INDEX "swipe_live_schedules_upcoming_idx" ON "swipe_live_schedules"("host_id", "starts_at") WHERE "live_id" IS NULL;

-- CreateIndex
CREATE INDEX "swipe_live_schedules_live_id_idx" ON "swipe_live_schedules"("live_id");

-- CreateIndex
CREATE INDEX "swipe_live_reminders_user_id_idx" ON "swipe_live_reminders"("user_id");

-- AddForeignKey
ALTER TABLE "swipe_live_schedules" ADD CONSTRAINT "swipe_live_schedules_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_live_schedules" ADD CONSTRAINT "swipe_live_schedules_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "swipe_live_streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_live_reminders" ADD CONSTRAINT "swipe_live_reminders_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "swipe_live_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_live_reminders" ADD CONSTRAINT "swipe_live_reminders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
