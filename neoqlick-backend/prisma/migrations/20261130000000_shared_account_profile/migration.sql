-- One profile for the three apps (architecture 5.5, decision 33): the account owns the username,
-- the year of birth, the gender and the country. Additive: nullable columns only.

-- CreateEnum
CREATE TYPE "AccountGender" AS ENUM ('WOMAN', 'MAN', 'NONBINARY');

-- AlterTable
ALTER TABLE "users" ADD COLUMN "birth_year" INTEGER,
ADD COLUMN "adult_confirmed_at" TIMESTAMPTZ(3),
ADD COLUMN "gender" "AccountGender",
ADD COLUMN "country" VARCHAR(2);

-- AlterTable: a sign-up link made before this has neither and still confirms.
ALTER TABLE "signup_tokens" ADD COLUMN "username" TEXT,
ADD COLUMN "birth_year" INTEGER;

-- Backfill from the apps' profiles. Gender and country: Swipe, then Videochat (then Cruising for
-- the country). The year: the later one when Swipe and Cruising differ. The age was confirmed
-- when the person first entered an app. Nothing already on the account is overwritten.
UPDATE "users" AS u
SET "birth_year" = COALESCE(u."birth_year", ages.year),
    "adult_confirmed_at" = COALESCE(u."adult_confirmed_at", ages.first_at),
    "gender" = COALESCE(u."gender", COALESCE(sp."gender"::text, vp."gender"::text)::"AccountGender"),
    -- Videochat's country was not checked as strictly: only a two-letter code goes on the account.
    "country" = COALESCE(
      u."country",
      sp."country",
      CASE WHEN vp."country" ~ '^[A-Z]{2}$' THEN vp."country" END,
      cp."country"
    )
FROM "users" AS base
LEFT JOIN "swipe_profiles" AS sp ON sp."user_id" = base."id"
LEFT JOIN "videochat_profiles" AS vp ON vp."user_id" = base."id"
LEFT JOIN "cruising_profiles" AS cp ON cp."user_id" = base."id"
CROSS JOIN LATERAL (
  SELECT
    NULLIF(GREATEST(COALESCE(sp."birth_year", 0), COALESCE(cp."birth_year", 0)), 0) AS year,
    NULLIF(
      LEAST(
        COALESCE(sp."adult_confirmed_at", 'infinity'::timestamptz),
        COALESCE(vp."adult_confirmed_at", 'infinity'::timestamptz),
        COALESCE(cp."accepted_at", 'infinity'::timestamptz)
      ),
      'infinity'::timestamptz
    ) AS first_at
) AS ages
WHERE u."id" = base."id"
  AND (sp."user_id" IS NOT NULL OR vp."user_id" IS NOT NULL OR cp."user_id" IS NOT NULL);

-- An empty username comes from the Cruising nickname when it is free as a username: the
-- pattern of every app, not reserved (the team's accounts may use reserved words) and not
-- another account's username. Nobody is renamed.
UPDATE "users" AS u
SET "username" = cp."nickname"
FROM "cruising_profiles" AS cp
WHERE cp."user_id" = u."id"
  AND u."username" IS NULL
  AND cp."nickname" ~ '^[a-z0-9_]{3,20}$'
  AND (
    u."role" = 'ADMIN'
    OR replace(cp."nickname", '_', '') <> ALL (ARRAY[
      'admin', 'administrator', 'neoqlick', 'support', 'soporte', 'help', 'ayuda', 'root', 'api',
      'www', 'mail', 'email', 'security', 'seguridad', 'staff', 'team', 'equipo', 'system',
      'sistema', 'moderator', 'moderador', 'official', 'oficial', 'hello', 'info', 'contact',
      'contacto', 'videochat', 'swipe', 'cruising', 'portal', 'null', 'undefined', 'anonymous',
      'member', 'members', 'miembro', 'miembros', 'nickname', 'apodo', 'deleted', 'eliminado',
      'unknown', 'desconocido'
    ])
  )
  AND NOT EXISTS (
    SELECT 1 FROM "users" AS other WHERE other."username" = cp."nickname"
  );

-- Swipe's age filter reads the year from its own profile: copy the account's where it has none.
-- Nothing else is copied down: a hidden gender or country would show to strangers.
UPDATE "swipe_profiles" AS sp
SET "birth_year" = u."birth_year"
FROM "users" AS u
WHERE u."id" = sp."user_id"
  AND sp."birth_year" IS NULL
  AND u."birth_year" IS NOT NULL;
