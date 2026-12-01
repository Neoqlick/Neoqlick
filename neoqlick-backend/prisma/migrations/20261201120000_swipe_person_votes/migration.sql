-- People are liked, not photos (architecture 6.2): one row per voter and person. This migration only
-- adds: `swipe_votes` and `swipe_photos.likes` stay, unused, and are dropped in a later migration,
-- after one month.

-- CreateTable
CREATE TABLE "swipe_person_votes" (
    "voter_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "like" BOOLEAN NOT NULL,
    "super_like" BOOLEAN NOT NULL DEFAULT false,
    "returns_at" TIMESTAMPTZ(3),
    "reported_at" TIMESTAMPTZ(3),
    "matched_at" TIMESTAMPTZ(3),
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_person_votes_pkey" PRIMARY KEY ("voter_id","owner_id")
);

-- CreateIndex
CREATE INDEX "swipe_person_votes_owner_id_created_at_idx" ON "swipe_person_votes"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "swipe_person_votes_owner_id_super_like_idx" ON "swipe_person_votes"("owner_id", "super_like");

-- CreateIndex
CREATE INDEX "swipe_person_votes_voter_id_created_at_idx" ON "swipe_person_votes"("voter_id", "created_at");

-- AddForeignKey
ALTER TABLE "swipe_person_votes" ADD CONSTRAINT "swipe_person_votes_voter_id_fkey" FOREIGN KEY ("voter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_person_votes" ADD CONSTRAINT "swipe_person_votes_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The deck finds people by their newest live public photo. A partial index: Prisma's schema cannot
-- express it; it is created here and `prisma migrate dev` leaves it alone.
CREATE INDEX "swipe_photos_owner_live_idx" ON "swipe_photos" ("owner_id", "created_at" DESC) WHERE "status" = 'LIVE' AND NOT "in_album";

-- The copy of what the old table knows, in this order, idempotent (`ON CONFLICT`), every statement
-- grouped by the pair. After a rollback to the old release and a new deploy the owner runs the same
-- three statements again with '-infinity' replaced by the day of the rollback, so that only what was
-- done since is copied (swipe-person-votes-migration.e2e-spec.ts reads this block and runs it).
-- copy:begin
-- 1. Reports of a photo (not of a chat, Flash or Now): the person was reported. A row made only for
--    this is synthetic: it has no real vote and is left out of the numbers.
INSERT INTO "swipe_person_votes" ("voter_id", "owner_id", "like", "super_like", "returns_at", "reported_at", "matched_at", "synthetic", "created_at")
SELECT r."reporter_id", r."reported_id", false, false, NULL, MIN(r."created_at"), NULL, true, MIN(r."created_at")
FROM "swipe_reports" r
WHERE r."about" = 'OTHER'
  AND (r."photo_id" IS NOT NULL OR r."transcript" = '[]'::jsonb)
  AND r."reporter_id" <> r."reported_id"
  AND r."created_at" >= TIMESTAMPTZ '-infinity'
GROUP BY r."reporter_id", r."reported_id"
ON CONFLICT ("voter_id", "owner_id") DO UPDATE
  SET "reported_at" = COALESCE("swipe_person_votes"."reported_at", EXCLUDED."reported_at");

-- 2. Likes: one row per pair; a love if any of its photos got one, dated by the love, else by the
--    latest like. Over a row of step 1 it sets the like and keeps `reported_at`; over a pass it wins
--    only if it is newer (a like given in the old release after a rollback).
INSERT INTO "swipe_person_votes" ("voter_id", "owner_id", "like", "super_like", "returns_at", "reported_at", "matched_at", "synthetic", "created_at")
SELECT v."voter_id", v."owner_id", true, bool_or(v."super_like"), NULL, NULL, NULL, false,
       COALESCE(MAX(v."created_at") FILTER (WHERE v."super_like"), MAX(v."created_at"))
FROM "swipe_votes" v
WHERE v."like"
  AND v."voter_id" <> v."owner_id"
  AND v."created_at" >= TIMESTAMPTZ '-infinity'
  AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = v."voter_id")
  AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = v."owner_id")
GROUP BY v."voter_id", v."owner_id"
ON CONFLICT ("voter_id", "owner_id") DO UPDATE
  SET "like" = true,
      "super_like" = EXCLUDED."super_like",
      "returns_at" = NULL,
      "created_at" = EXCLUDED."created_at",
      "synthetic" = false
  WHERE "swipe_person_votes"."synthetic"
     OR (NOT "swipe_person_votes"."like" AND EXCLUDED."created_at" > "swipe_person_votes"."created_at");

-- 3. Matches, in both directions: `matched_at` is what stops an ended match from being made again.
--    A row made only for this is synthetic; over an existing row only `matched_at` is set.
INSERT INTO "swipe_person_votes" ("voter_id", "owner_id", "like", "super_like", "returns_at", "reported_at", "matched_at", "synthetic", "created_at")
SELECT p."voter_id", p."owner_id", false, false, NULL, NULL, MIN(p."matched_at"), true, MIN(p."matched_at")
FROM (
  SELECT m."user_a_id" AS "voter_id", m."user_b_id" AS "owner_id", m."created_at" AS "matched_at"
  FROM "swipe_matches" m
  WHERE m."created_at" >= TIMESTAMPTZ '-infinity'
  UNION ALL
  SELECT m."user_b_id", m."user_a_id", m."created_at"
  FROM "swipe_matches" m
  WHERE m."created_at" >= TIMESTAMPTZ '-infinity'
) p
GROUP BY p."voter_id", p."owner_id"
ON CONFLICT ("voter_id", "owner_id") DO UPDATE
  SET "matched_at" = COALESCE("swipe_person_votes"."matched_at", EXCLUDED."matched_at");
-- copy:end
