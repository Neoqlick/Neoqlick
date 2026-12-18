-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "app" "AdultApp" NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "actor_id" UUID,
    "data" JSONB NOT NULL DEFAULT '{}',
    "group_key" VARCHAR(80),
    "read_at" TIMESTAMPTZ(3),
    "pushed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "origin_app" "AdultApp" NOT NULL,
    "locale" "Locale" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_accepted_at" TIMESTAMPTZ(3),

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "user_id" UUID NOT NULL,
    "app" "AdultApp" NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "centre" BOOLEAN NOT NULL DEFAULT true,
    "push" BOOLEAN NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id","app","kind")
);

-- CreateTable
CREATE TABLE "notification_settings" (
    "user_id" UUID NOT NULL,
    "time_zone" VARCHAR(64),
    "quiet_enabled" BOOLEAN NOT NULL DEFAULT false,
    "quiet_from" VARCHAR(5) NOT NULL DEFAULT '23:00',
    "quiet_to" VARCHAR(5) NOT NULL DEFAULT '08:00',
    "daily_limit" INTEGER NOT NULL DEFAULT 50,
    "pushed_day" DATE,
    "pushed_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "notification_app_settings" (
    "user_id" UUID NOT NULL,
    "app" "AdultApp" NOT NULL,
    "push_on" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "notification_app_settings_pkey" PRIMARY KEY ("user_id","app")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_id_idx" ON "notifications"("user_id", "created_at" DESC, "id");

-- CreateIndex
CREATE INDEX "notifications_user_id_app_read_at_idx" ON "notifications"("user_id", "app", "read_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_group_key_idx" ON "notifications"("user_id", "group_key");

-- CreateIndex
CREATE INDEX "notifications_user_id_actor_id_idx" ON "notifications"("user_id", "actor_id");

-- CreateIndex
CREATE INDEX "notifications_expires_at_idx" ON "notifications"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "push_subscriptions_user_id_origin_app_idx" ON "push_subscriptions"("user_id", "origin_app");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_app_settings" ADD CONSTRAINT "notification_app_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checks Prisma's schema cannot express: they are created here and `prisma migrate dev` leaves them
-- alone. The daily limit is between 5 and 100, `HH:MM` is a clock time, and a count never goes
-- below zero.
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_daily_limit_check" CHECK ("daily_limit" BETWEEN 5 AND 100);
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_quiet_from_check" CHECK ("quiet_from" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_quiet_to_check" CHECK ("quiet_to" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_pushed_count_check" CHECK ("pushed_count" >= 0);

-- Expand only: nothing reads or writes these tables yet and the old tables and columns
-- (`cruising_notifications`, the three `*_push_subscriptions`, `favorite_alerts`, `peak_alerts`) are
-- untouched, so the previous release keeps working and a rollback to it needs nothing undone.
--
-- The copy of what the old structures know, in this order. Every statement is idempotent (`ON
-- CONFLICT DO NOTHING`, ids kept), so running the block again changes nothing. The next step
-- deletes the new tables' rows and runs the same statements again in one transaction, so that what
-- was done in the old tables between the two releases is not lost
-- (notification-centre-migration.e2e-spec.ts reads this block and runs it).
-- copy:begin
-- 1. Every Cruising notification. `actor_id` only where the row can say who: the other member of
--    the conversation for a message, and for a shared album (the owner is the other member of the
--    conversation it was shared in) and a cancelled meetup (its host, when it is not the person
--    told). Otherwise null. Expiry is 30 days after the row was created, as the centre keeps them.
INSERT INTO "notifications" ("id", "user_id", "app", "kind", "actor_id", "data", "group_key", "read_at", "pushed_at", "created_at", "expires_at")
SELECT n."id", n."user_id", 'CRUISING'::"AdultApp", n."kind"::text,
  CASE
    WHEN n."kind" IN ('MESSAGE', 'ALBUM_SHARED') THEN (
      SELECT CASE WHEN c."user_a_id" = n."user_id" THEN c."user_b_id" ELSE c."user_a_id" END
      FROM "cruising_conversations" c
      WHERE c."id" = CASE WHEN n."data"->>'conversationId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (n."data"->>'conversationId')::uuid END
        AND n."user_id" IN (c."user_a_id", c."user_b_id")
    )
    WHEN n."kind" = 'MEETUP_CANCELLED' THEN (
      SELECT m."host_id"
      FROM "cruising_meetups" m
      WHERE m."id" = CASE WHEN n."data"->>'meetupId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (n."data"->>'meetupId')::uuid END
        AND m."host_id" <> n."user_id"
    )
    ELSE NULL
  END,
  n."data", n."group_key", n."read_at", NULL, n."created_at", n."created_at" + INTERVAL '30 days'
FROM "cruising_notifications" n
ON CONFLICT DO NOTHING;

-- 2. The three push tables become devices of their app's origin. The language is the row's for Swipe
--    and the video chat (an unknown one becomes English), the account's for Cruising.
INSERT INTO "push_subscriptions" ("id", "user_id", "endpoint", "p256dh", "auth", "origin_app", "locale", "created_at")
SELECT s."id", s."user_id", s."endpoint", s."p256dh", s."auth", 'CRUISING'::"AdultApp", u."locale", s."created_at"
FROM "cruising_push_subscriptions" s
JOIN "users" u ON u."id" = s."user_id"
ON CONFLICT DO NOTHING;

INSERT INTO "push_subscriptions" ("id", "user_id", "endpoint", "p256dh", "auth", "origin_app", "locale", "created_at")
SELECT s."id", s."user_id", s."endpoint", s."p256dh", s."auth", 'SWIPE'::"AdultApp",
  (CASE WHEN UPPER(s."locale") IN ('EN', 'ES', 'FR', 'DE', 'IT', 'PT') THEN UPPER(s."locale") ELSE 'EN' END)::"Locale",
  s."created_at"
FROM "swipe_push_subscriptions" s
ON CONFLICT DO NOTHING;

INSERT INTO "push_subscriptions" ("id", "user_id", "endpoint", "p256dh", "auth", "origin_app", "locale", "created_at")
SELECT s."id", s."user_id", s."endpoint", s."p256dh", s."auth", 'VIDEOCHAT'::"AdultApp",
  (CASE WHEN UPPER(s."locale") IN ('EN', 'ES', 'FR', 'DE', 'IT', 'PT') THEN UPPER(s."locale") ELSE 'EN' END)::"Locale",
  s."created_at"
FROM "videochat_push_subscriptions" s
ON CONFLICT DO NOTHING;

-- 3. An app's push is on exactly when the person has a device of that origin today.
INSERT INTO "notification_app_settings" ("user_id", "app", "push_on")
SELECT DISTINCT p."user_id", p."origin_app", true
FROM "push_subscriptions" p
ON CONFLICT DO NOTHING;

-- 4. The choices people made, computed from today's columns so each one's effective choices stay
--    the same. `favorite_alerts = false` silences the push of the three favourite kinds, with or
--    without a device.
INSERT INTO "notification_preferences" ("user_id", "app", "kind", "centre", "push")
SELECT p."user_id", 'CRUISING'::"AdultApp", k."kind", true, false
FROM "cruising_profiles" p
CROSS JOIN (VALUES ('FAVORITE_ACTIVITY'), ('MEETUP_PLANNED'), ('SAFETY_ALERT')) AS k("kind")
WHERE p."favorite_alerts" = false
ON CONFLICT DO NOTHING;

-- 5. `peak_alerts = true` turns the peak time push on.
INSERT INTO "notification_preferences" ("user_id", "app", "kind", "centre", "push")
SELECT p."user_id", 'VIDEOCHAT'::"AdultApp", 'PEAK_TIME', true, true
FROM "videochat_profiles" p
WHERE p."peak_alerts" = true
ON CONFLICT DO NOTHING;

-- 6. Before this, a video chat device also meant "tell me when someone is waiting": now that is an
--    explicit row, which later devices never reset.
INSERT INTO "notification_preferences" ("user_id", "app", "kind", "centre", "push")
SELECT DISTINCT p."user_id", 'VIDEOCHAT'::"AdultApp", 'WAITING', true, true
FROM "push_subscriptions" p
WHERE p."origin_app" = 'VIDEOCHAT'
ON CONFLICT DO NOTHING;
-- copy:end
