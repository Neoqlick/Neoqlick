-- Switch: from here the new tables are written (the producers, the push devices and the
-- preferences move to them) and the old ones are only written back to, so a revert to the previous
-- release still finds every device and every switch (`favorite_alerts`, `peak_alerts`).
--
-- Nothing wrote the new tables since the expand. The block below deletes their rows and copies
-- everything again, with the statements of the expand, in this one migration (Prisma runs a
-- migration file as one transaction): a merge (`ON CONFLICT DO NOTHING`) would lose the read marks,
-- the folded counts, the devices that were removed and the switches that were flipped in the old
-- tables between the two releases. Running the block again gives the same rows
-- (notification-centre-switch.e2e-spec.ts reads it and runs it).
-- `notification_settings` is left alone: the copy never writes it.
-- switch:begin
DELETE FROM "notifications";
DELETE FROM "push_subscriptions";
DELETE FROM "notification_preferences";
DELETE FROM "notification_app_settings";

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

-- 7. A person keeps at most 10 devices, the oldest dropped (the three old tables allowed 5, 10 and
--    10). The switches above were computed before this, so an app whose devices were all dropped
--    stays on and its page offers "Turn on for this device". The dropped endpoints are deleted
--    from the three old tables too, so a revert does not bring them back (one statement: every
--    data-modifying part of a WITH runs, whether or not the main query reads it).
WITH dropped AS (
  DELETE FROM "push_subscriptions" AS p
  USING (
    SELECT "id" FROM (
      SELECT "id", row_number() OVER (PARTITION BY "user_id" ORDER BY "created_at" DESC, "id" DESC) AS rn
      FROM "push_subscriptions"
    ) AS ranked
    WHERE ranked.rn > 10
  ) AS old
  WHERE p."id" = old."id"
  RETURNING p."endpoint"
),
cruising AS (
  DELETE FROM "cruising_push_subscriptions" WHERE "endpoint" IN (SELECT "endpoint" FROM dropped)
),
swipe AS (
  DELETE FROM "swipe_push_subscriptions" WHERE "endpoint" IN (SELECT "endpoint" FROM dropped)
),
videochat AS (
  DELETE FROM "videochat_push_subscriptions" WHERE "endpoint" IN (SELECT "endpoint" FROM dropped)
)
SELECT count(*) FROM dropped;
-- switch:end
