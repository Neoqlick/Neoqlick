-- Neoqlick baseline: the Neoqlick tables of the Codeqlick API (same names), one migration.

-- City search ignores accents (Cruising places).
CREATE EXTENSION IF NOT EXISTS unaccent;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'CLIENT');

-- CreateEnum
CREATE TYPE "Locale" AS ENUM ('EN', 'ES', 'FR', 'DE', 'IT', 'PT');

-- CreateEnum
CREATE TYPE "WebAuthnChallengePurpose" AS ENUM ('REGISTER', 'LOGIN');

-- CreateEnum
CREATE TYPE "VideochatReportReason" AS ENUM ('MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'HARASSMENT', 'HATE', 'SPAM', 'OTHER');

-- CreateEnum
CREATE TYPE "VideochatReportStatus" AS ENUM ('OPEN', 'DISMISSED', 'ACTIONED');

-- CreateEnum
CREATE TYPE "VideochatVerificationStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VideochatGender" AS ENUM ('WOMAN', 'MAN', 'NONBINARY');

-- CreateEnum
CREATE TYPE "VideochatSanctionKind" AS ENUM ('SUSPENDED', 'LIFTED');

-- CreateEnum
CREATE TYPE "VideochatAppealStatus" AS ENUM ('OPEN', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SwipeGender" AS ENUM ('WOMAN', 'MAN', 'NONBINARY');

-- CreateEnum
CREATE TYPE "SwipeVerificationStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SwipePhotoStatus" AS ENUM ('PENDING', 'LIVE', 'REJECTED', 'HIDDEN');

-- CreateEnum
CREATE TYPE "SwipeReportReason" AS ENUM ('MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER');

-- CreateEnum
CREATE TYPE "SwipeReportStatus" AS ENUM ('OPEN', 'DISMISSED', 'ACTIONED');

-- CreateEnum
CREATE TYPE "SwipeTakedownStatus" AS ENUM ('OPEN', 'REMOVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "ErrorSource" AS ENUM ('API', 'WEB_SERVER', 'WEB_BROWSER', 'CSP');

-- CreateEnum
CREATE TYPE "CruisingSpotType" AS ENUM ('BEACH', 'PARK', 'FOREST', 'REST_AREA', 'SAUNA', 'BAR_CLUB', 'CINEMA', 'OTHER');

-- CreateEnum
CREATE TYPE "CruisingSpotTag" AS ENUM ('NUDIST', 'DAY', 'NIGHT', 'PARKING', 'PUBLIC_TRANSPORT', 'HARD_ACCESS', 'LIT', 'SECLUDED', 'INDOOR', 'ACCESSIBLE', 'GLORY_HOLES', 'DARKROOM');

-- CreateEnum
CREATE TYPE "CruisingSpotStatus" AS ENUM ('PENDING', 'LIVE', 'REJECTED', 'HIDDEN', 'REMOVED');

-- CreateEnum
CREATE TYPE "CruisingReviewStatus" AS ENUM ('LIVE', 'HIDDEN');

-- CreateEnum
CREATE TYPE "CruisingReportTarget" AS ENUM ('SPOT', 'REVIEW', 'PROFILE', 'CONVERSATION', 'MEDIA', 'MEETUP', 'ALERT', 'ROOM_MESSAGE');

-- CreateEnum
CREATE TYPE "CruisingLookingFor" AS ENUM ('CHAT', 'FRIENDS', 'DATES', 'FUN', 'GROUP');

-- CreateEnum
CREATE TYPE "CruisingReportReason" AS ENUM ('MINOR', 'ILLEGAL', 'DANGER', 'WRONG_INFO', 'HARASSMENT', 'SPAM', 'OTHER', 'NON_CONSENSUAL', 'STOLEN');

-- CreateEnum
CREATE TYPE "CruisingVerificationStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CruisingMediaKind" AS ENUM ('PHOTO', 'VIDEO');

-- CreateEnum
CREATE TYPE "CruisingMediaAlbum" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateEnum
CREATE TYPE "CruisingMediaStatus" AS ENUM ('PROCESSING', 'LIVE', 'HIDDEN', 'FAILED');

-- CreateEnum
CREATE TYPE "CruisingReportStatus" AS ENUM ('OPEN', 'DISMISSED', 'ACTIONED');

-- CreateEnum
CREATE TYPE "CruisingTakedownStatus" AS ENUM ('OPEN', 'REMOVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "CruisingAlertChannel" AS ENUM ('PUSH', 'EMAIL');

-- CreateEnum
CREATE TYPE "CruisingPrepStatus" AS ENUM ('ON_PREP', 'NOT_ON_PREP');

-- CreateEnum
CREATE TYPE "CruisingContactStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REFUSED');

-- CreateEnum
CREATE TYPE "CruisingMeetupStatus" AS ENUM ('LIVE', 'HIDDEN', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CruisingSafetyKind" AS ENUM ('POLICE', 'THEFT', 'AGGRESSION', 'SURVEILLANCE', 'CLOSED', 'OTHER');

-- CreateEnum
CREATE TYPE "CruisingSafetyVoteKind" AS ENUM ('CONFIRM', 'GONE');

-- CreateEnum
CREATE TYPE "CruisingNotificationKind" AS ENUM ('MESSAGE', 'WINK', 'VISITS', 'FAVORITE_ACTIVITY', 'MEETUP_PLANNED', 'MEETUP_CANCELLED', 'SAFETY_ALERT', 'ALBUM_SHARED', 'SPOT_PUBLISHED', 'SPOT_REJECTED', 'SPOT_REMOVED', 'MEDIA_REMOVED', 'VERIFICATION_DECIDED');

-- CreateEnum
CREATE TYPE "AdultApp" AS ENUM ('CRUISING', 'SWIPE', 'VIDEOCHAT');

-- CreateEnum
CREATE TYPE "AdultVerificationStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AdultSuspensionCategory" AS ENUM ('MINOR', 'NON_CONSENSUAL', 'ILLEGAL');

-- CreateEnum
CREATE TYPE "AdultSuspensionReviewStatus" AS ENUM ('PENDING', 'SHARED', 'KEPT');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "avatar_key" TEXT,
    "role" "Role" NOT NULL DEFAULT 'CLIENT',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "locale" "Locale" NOT NULL DEFAULT 'EN',
    "totp_secret" TEXT,
    "totp_enabled_at" TIMESTAMPTZ(3),
    "totp_last_step" INTEGER,
    "totp_recovery_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signup_app" TEXT,
    "terms_version" TEXT,
    "terms_accepted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "replaced_by_id" UUID,
    "user_agent" TEXT,
    "ip" TEXT,
    "client" TEXT,
    "parent_family_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sso_codes" (
    "id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "client" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "parent_family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "family_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sso_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "passkeys" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "device_type" TEXT NOT NULL,
    "backed_up" BOOLEAN NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3),

    CONSTRAINT "passkeys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webauthn_challenges" (
    "id" UUID NOT NULL,
    "purpose" "WebAuthnChallengePurpose" NOT NULL,
    "challenge" TEXT NOT NULL,
    "user_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webauthn_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_change_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "new_email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_change_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signup_tokens" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "locale" "Locale" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "app" TEXT,
    "terms_version" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signup_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_log" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_name" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "target_label" TEXT,
    "details" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videochat_profiles" (
    "user_id" UUID NOT NULL,
    "adult_confirmed_at" TIMESTAMPTZ(3) NOT NULL,
    "terms_version" TEXT NOT NULL,
    "terms_accepted_at" TIMESTAMPTZ(3) NOT NULL,
    "age_verified_at" TIMESTAMPTZ(3),
    "suspended_at" TIMESTAMPTZ(3),
    "suspended_until" TIMESTAMPTZ(3),
    "suspension_reason" TEXT,
    "suspension_category" VARCHAR(20),
    "nickname" TEXT,
    "gender" "VideochatGender",
    "seeking" "VideochatGender"[] DEFAULT ARRAY[]::"VideochatGender"[],
    "country" TEXT,
    "language" TEXT,
    "same_country_only" BOOLEAN NOT NULL DEFAULT false,
    "same_language_only" BOOLEAN NOT NULL DEFAULT false,
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "push_notified_at" TIMESTAMPTZ(3),
    "peak_alerts" BOOLEAN NOT NULL DEFAULT false,
    "peak_notified_at" TIMESTAMPTZ(3),
    "suspicion_cleared_at" TIMESTAMPTZ(3),
    "verification_status" "VideochatVerificationStatus" NOT NULL DEFAULT 'NONE',
    "verification_key" TEXT,
    "verification_note" TEXT,
    "verification_sent_at" TIMESTAMPTZ(3),
    "verified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "videochat_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "videochat_push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "videochat_push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videochat_reports" (
    "id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "reported_id" UUID NOT NULL,
    "reason" "VideochatReportReason" NOT NULL,
    "details" TEXT,
    "transcript" JSONB NOT NULL DEFAULT '[]',
    "status" "VideochatReportStatus" NOT NULL DEFAULT 'OPEN',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "videochat_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videochat_blocks" (
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source_app" "AdultApp",

    CONSTRAINT "videochat_blocks_pkey" PRIMARY KEY ("blocker_id","blocked_id")
);

-- CreateTable
CREATE TABLE "videochat_likes" (
    "from_id" UUID NOT NULL,
    "to_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "videochat_likes_pkey" PRIMARY KEY ("from_id","to_id")
);

-- CreateTable
CREATE TABLE "videochat_call_logs" (
    "id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_sec" INTEGER NOT NULL,
    "wait_sec" INTEGER,

    CONSTRAINT "videochat_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videochat_active_days" (
    "day" DATE NOT NULL,
    "user_id" UUID NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "short_calls" INTEGER NOT NULL DEFAULT 0,
    "skipped_fast" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "videochat_active_days_pkey" PRIMARY KEY ("day","user_id")
);

-- CreateTable
CREATE TABLE "videochat_sanctions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "VideochatSanctionKind" NOT NULL,
    "reason" TEXT,
    "until" TIMESTAMPTZ(3),
    "by_id" UUID,
    "report_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "videochat_sanctions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videochat_appeals" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "sanction_id" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "status" "VideochatAppealStatus" NOT NULL DEFAULT 'OPEN',
    "response" TEXT,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "videochat_appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_profiles" (
    "user_id" UUID NOT NULL,
    "adult_confirmed_at" TIMESTAMPTZ(3) NOT NULL,
    "terms_version" TEXT NOT NULL,
    "terms_accepted_at" TIMESTAMPTZ(3) NOT NULL,
    "nickname" TEXT,
    "gender" "SwipeGender",
    "seeking" "SwipeGender"[] DEFAULT ARRAY[]::"SwipeGender"[],
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bio" VARCHAR(160),
    "birth_year" INTEGER,
    "country" VARCHAR(2),
    "age_min" INTEGER NOT NULL DEFAULT 18,
    "age_max" INTEGER NOT NULL DEFAULT 99,
    "same_country" BOOLEAN NOT NULL DEFAULT false,
    "email_alerts" BOOLEAN NOT NULL DEFAULT true,
    "blur_photos" BOOLEAN NOT NULL DEFAULT false,
    "verification_status" "SwipeVerificationStatus" NOT NULL DEFAULT 'NONE',
    "verification_key" TEXT,
    "verification_note" TEXT,
    "verification_sent_at" TIMESTAMPTZ(3),
    "verified_at" TIMESTAMPTZ(3),
    "suspended_at" TIMESTAMPTZ(3),
    "suspended_until" TIMESTAMPTZ(3),
    "suspension_reason" TEXT,
    "suspension_category" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "swipe_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "swipe_photos" (
    "id" UUID NOT NULL,
    "ref" VARCHAR(12) NOT NULL,
    "owner_id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "hash" VARCHAR(16) NOT NULL,
    "status" "SwipePhotoStatus" NOT NULL DEFAULT 'PENDING',
    "reject_reason" TEXT,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "watermarked" BOOLEAN NOT NULL DEFAULT false,
    "in_album" BOOLEAN NOT NULL DEFAULT false,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_votes" (
    "voter_id" UUID NOT NULL,
    "photo_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "like" BOOLEAN NOT NULL,
    "super_like" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_votes_pkey" PRIMARY KEY ("voter_id","photo_id")
);

-- CreateTable
CREATE TABLE "swipe_matches" (
    "id" UUID NOT NULL,
    "user_a_id" UUID NOT NULL,
    "user_b_id" UUID NOT NULL,
    "last_message_at" TIMESTAMPTZ(3),
    "read_a_at" TIMESTAMPTZ(3),
    "read_b_at" TIMESTAMPTZ(3),
    "notified_a_at" TIMESTAMPTZ(3),
    "notified_b_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_messages" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_reports" (
    "id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "reported_id" UUID NOT NULL,
    "photo_id" UUID,
    "reason" "SwipeReportReason" NOT NULL,
    "details" VARCHAR(1000),
    "transcript" JSONB NOT NULL DEFAULT '[]',
    "status" "SwipeReportStatus" NOT NULL DEFAULT 'OPEN',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_blocks" (
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source_app" "AdultApp",

    CONSTRAINT "swipe_blocks_pkey" PRIMARY KEY ("blocker_id","blocked_id")
);

-- CreateTable
CREATE TABLE "swipe_takedowns" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "photo_ref" VARCHAR(40),
    "photo_id" UUID,
    "reason" "SwipeReportReason" NOT NULL,
    "details" VARCHAR(2000) NOT NULL,
    "locale" "Locale" NOT NULL DEFAULT 'ES',
    "status" "SwipeTakedownStatus" NOT NULL DEFAULT 'OPEN',
    "response" VARCHAR(2000),
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_takedowns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "swipe_blocked_hashes" (
    "hash" VARCHAR(16) NOT NULL,
    "reason" "SwipeReportReason" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_blocked_hashes_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "error_groups" (
    "id" UUID NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "source" "ErrorSource" NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "stack" VARCHAR(8000),
    "method" VARCHAR(10),
    "path" VARCHAR(500),
    "reference" VARCHAR(100),
    "user_agent" VARCHAR(300),
    "count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "error_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_profiles" (
    "user_id" UUID NOT NULL,
    "birth_year" INTEGER NOT NULL,
    "terms_version" TEXT NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL,
    "email_alerts" BOOLEAN NOT NULL DEFAULT true,
    "suspended_at" TIMESTAMPTZ(3),
    "suspended_until" TIMESTAMPTZ(3),
    "suspension_reason" VARCHAR(500),
    "suspension_category" VARCHAR(20),
    "nickname" VARCHAR(20),
    "bio" VARCHAR(160) NOT NULL DEFAULT '',
    "country" VARCHAR(2),
    "looking_for" "CruisingLookingFor"[] DEFAULT ARRAY[]::"CruisingLookingFor"[],
    "show_age" BOOLEAN NOT NULL DEFAULT true,
    "verification_status" "CruisingVerificationStatus" NOT NULL DEFAULT 'NONE',
    "verification_key" TEXT,
    "verification_note" VARCHAR(500),
    "verification_sent_at" TIMESTAMPTZ(3),
    "verified_at" TIMESTAMPTZ(3),
    "verification_tries" INTEGER NOT NULL DEFAULT 0,
    "verification_tries_since" TIMESTAMPTZ(3),
    "uploads" INTEGER NOT NULL DEFAULT 0,
    "uploads_since" TIMESTAMPTZ(3),
    "favorite_alerts" BOOLEAN NOT NULL DEFAULT true,
    "favorite_emails" BOOLEAN NOT NULL DEFAULT false,
    "health_consent_at" TIMESTAMPTZ(3),
    "prep_status" "CruisingPrepStatus",
    "last_tested_month" VARCHAR(7),
    "health_visible" BOOLEAN NOT NULL DEFAULT false,
    "reminder_months" INTEGER,
    "health_reminded_at" TIMESTAMPTZ(3),
    "spots_live" INTEGER NOT NULL DEFAULT 0,
    "helpful_received" INTEGER NOT NULL DEFAULT 0,
    "reviews_written" INTEGER NOT NULL DEFAULT 0,
    "room_muted_until" TIMESTAMPTZ(3),
    "show_visits" BOOLEAN NOT NULL DEFAULT false,
    "onboarding_done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "cruising_spots" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "type" "CruisingSpotType" NOT NULL,
    "lat" DECIMAL(8,5) NOT NULL,
    "lng" DECIMAL(8,5) NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "city" VARCHAR(80) NOT NULL,
    "city_slug" VARCHAR(100) NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "best_times" VARCHAR(200),
    "tags" "CruisingSpotTag"[] DEFAULT ARRAY[]::"CruisingSpotTag"[],
    "opening_hours" VARCHAR(200),
    "tips" VARCHAR(500),
    "time_zone" VARCHAR(64),
    "hour_check_ins" INTEGER NOT NULL DEFAULT 0,
    "hours_decayed_at" TIMESTAMPTZ(3),
    "status" "CruisingSpotStatus" NOT NULL DEFAULT 'PENDING',
    "reject_reason" VARCHAR(500),
    "created_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "rating_avg" DECIMAL(3,2) NOT NULL DEFAULT 0,
    "rating_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_spots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_reviews" (
    "id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" VARCHAR(1000),
    "status" "CruisingReviewStatus" NOT NULL DEFAULT 'LIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_reports" (
    "id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "target_type" "CruisingReportTarget" NOT NULL,
    "spot_id" UUID,
    "review_id" UUID,
    "media_id" UUID,
    "meetup_id" UUID,
    "safety_alert_id" UUID,
    "room_message_id" UUID,
    "reported_id" UUID,
    "reason" "CruisingReportReason" NOT NULL,
    "details" VARCHAR(1000),
    "transcript" JSONB NOT NULL DEFAULT '[]',
    "status" "CruisingReportStatus" NOT NULL DEFAULT 'OPEN',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_takedowns" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "spot_link" VARCHAR(300),
    "spot_id" UUID,
    "media_ref" VARCHAR(12),
    "media_id" UUID,
    "reason" "CruisingReportReason" NOT NULL,
    "details" VARCHAR(2000) NOT NULL,
    "locale" "Locale" NOT NULL DEFAULT 'EN',
    "status" "CruisingTakedownStatus" NOT NULL DEFAULT 'OPEN',
    "response" VARCHAR(2000),
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_takedowns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_media" (
    "id" UUID NOT NULL,
    "ref" VARCHAR(12) NOT NULL,
    "owner_id" UUID NOT NULL,
    "kind" "CruisingMediaKind" NOT NULL,
    "album" "CruisingMediaAlbum" NOT NULL DEFAULT 'PUBLIC',
    "status" "CruisingMediaStatus" NOT NULL DEFAULT 'PROCESSING',
    "storage_key" TEXT,
    "poster_key" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "duration_seconds" INTEGER,
    "hash" VARCHAR(16),
    "failure" VARCHAR(300),
    "cover" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_blocked_hashes" (
    "hash" VARCHAR(16) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_blocked_hashes_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "cruising_check_ins" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_check_ins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_nickname_changes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "old_nickname" VARCHAR(20) NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_nickname_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_conversation_starts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_conversation_starts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_conversations" (
    "id" UUID NOT NULL,
    "user_a_id" UUID NOT NULL,
    "user_b_id" UUID NOT NULL,
    "starter_id" UUID NOT NULL,
    "last_message_at" TIMESTAMPTZ(3),
    "read_a_at" TIMESTAMPTZ(3),
    "read_b_at" TIMESTAMPTZ(3),
    "notified_a_at" TIMESTAMPTZ(3),
    "notified_b_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_blocks" (
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source_app" "AdultApp",

    CONSTRAINT "cruising_blocks_pkey" PRIMARY KEY ("blocker_id","blocked_id")
);

-- CreateTable
CREATE TABLE "cruising_favorites" (
    "user_id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_favorites_pkey" PRIMARY KEY ("user_id","spot_id")
);

-- CreateTable
CREATE TABLE "cruising_alerts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "channel" "CruisingAlertChannel" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_trusted_contacts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "display_name" VARCHAR(40) NOT NULL,
    "locale" "Locale" NOT NULL DEFAULT 'EN',
    "status" "CruisingContactStatus" NOT NULL DEFAULT 'PENDING',
    "invite_token_hash" VARCHAR(64),
    "responded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_trusted_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_timers" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "message" VARCHAR(200),
    "spot_id" UUID,
    "warned_at" TIMESTAMPTZ(3),
    "fired_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_timers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_health_centers" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "address" VARCHAR(200) NOT NULL,
    "lat" DECIMAL(8,5) NOT NULL,
    "lng" DECIMAL(8,5) NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "city" VARCHAR(80) NOT NULL,
    "city_slug" VARCHAR(100) NOT NULL,
    "url" VARCHAR(300),
    "phone" VARCHAR(40),
    "free" BOOLEAN NOT NULL DEFAULT false,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "rapid" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cruising_health_centers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_spot_hours" (
    "spot_id" UUID NOT NULL,
    "day" SMALLINT NOT NULL,
    "hour" SMALLINT NOT NULL,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "cruising_spot_hours_pkey" PRIMARY KEY ("spot_id","day","hour")
);

-- CreateTable
CREATE TABLE "cruising_review_votes" (
    "review_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_review_votes_pkey" PRIMARY KEY ("review_id","user_id")
);

-- CreateTable
CREATE TABLE "cruising_meetups" (
    "id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500) NOT NULL DEFAULT '',
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "capacity" INTEGER,
    "status" "CruisingMeetupStatus" NOT NULL DEFAULT 'LIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_meetups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_meetup_attendees" (
    "meetup_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_meetup_attendees_pkey" PRIMARY KEY ("meetup_id","user_id")
);

-- CreateTable
CREATE TABLE "cruising_trips" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "city_slug" VARCHAR(100) NOT NULL,
    "city" VARCHAR(80) NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "listed" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_safety_alerts" (
    "id" UUID NOT NULL,
    "spot_id" UUID NOT NULL,
    "poster_id" UUID,
    "kind" "CruisingSafetyKind" NOT NULL,
    "note" VARCHAR(200),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_safety_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_safety_votes" (
    "alert_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "CruisingSafetyVoteKind" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_safety_votes_pkey" PRIMARY KEY ("alert_id","user_id")
);

-- CreateTable
CREATE TABLE "cruising_album_grants" (
    "owner_id" UUID NOT NULL,
    "grantee_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_album_grants_pkey" PRIMARY KEY ("owner_id","grantee_id")
);

-- CreateTable
CREATE TABLE "cruising_room_messages" (
    "id" UUID NOT NULL,
    "country_code" VARCHAR(2) NOT NULL,
    "city_slug" VARCHAR(100) NOT NULL,
    "user_id" UUID NOT NULL,
    "text" VARCHAR(500) NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_room_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_winks" (
    "id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_winks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cruising_profile_views" (
    "viewer_id" UUID NOT NULL,
    "viewed_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_profile_views_pkey" PRIMARY KEY ("viewer_id","viewed_id","day")
);

-- CreateTable
CREATE TABLE "cruising_notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "CruisingNotificationKind" NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "group_key" VARCHAR(80),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cruising_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adult_verifications" (
    "user_id" UUID NOT NULL,
    "status" "AdultVerificationStatus" NOT NULL DEFAULT 'NONE',
    "source_app" "AdultApp",
    "verified_name" VARCHAR(40),
    "photo_key" TEXT,
    "note" VARCHAR(500),
    "sent_at" TIMESTAMPTZ(3),
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "tries_since" TIMESTAMPTZ(3),
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawn_reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "adult_verifications_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "adult_suspensions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "category" "AdultSuspensionCategory" NOT NULL,
    "source_app" "AdultApp" NOT NULL,
    "report_id" UUID,
    "reason" VARCHAR(500) NOT NULL,
    "until" TIMESTAMPTZ(3),
    "by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lifted_at" TIMESTAMPTZ(3),
    "lifted_by_id" UUID,
    "lift_reason" VARCHAR(500),

    CONSTRAINT "adult_suspensions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adult_banned_emails" (
    "id" UUID NOT NULL,
    "email_hash" VARCHAR(64) NOT NULL,
    "category" "AdultSuspensionCategory" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "adult_banned_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adult_suspension_reviews" (
    "app" "AdultApp" NOT NULL,
    "user_id" UUID NOT NULL,
    "suspended_at" TIMESTAMPTZ(3) NOT NULL,
    "category" "AdultSuspensionCategory" NOT NULL,
    "report_id" UUID,
    "status" "AdultSuspensionReviewStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adult_suspension_reviews_pkey" PRIMARY KEY ("app","user_id","suspended_at")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_family_id_idx" ON "sessions"("family_id");

-- CreateIndex
CREATE INDEX "sessions_parent_family_id_idx" ON "sessions"("parent_family_id");

-- CreateIndex
CREATE UNIQUE INDEX "sso_codes_code_hash_key" ON "sso_codes"("code_hash");

-- CreateIndex
CREATE INDEX "sso_codes_user_id_idx" ON "sso_codes"("user_id");

-- CreateIndex
CREATE INDEX "sso_codes_expires_at_idx" ON "sso_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "passkeys_credential_id_key" ON "passkeys"("credential_id");

-- CreateIndex
CREATE INDEX "passkeys_user_id_idx" ON "passkeys"("user_id");

-- CreateIndex
CREATE INDEX "webauthn_challenges_user_id_idx" ON "webauthn_challenges"("user_id");

-- CreateIndex
CREATE INDEX "webauthn_challenges_expires_at_idx" ON "webauthn_challenges"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_change_tokens_token_hash_key" ON "email_change_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_change_tokens_user_id_idx" ON "email_change_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "signup_tokens_token_hash_key" ON "signup_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "signup_tokens_email_idx" ON "signup_tokens"("email");

-- CreateIndex
CREATE INDEX "activity_log_created_at_idx" ON "activity_log"("created_at");

-- CreateIndex
CREATE INDEX "activity_log_target_type_created_at_idx" ON "activity_log"("target_type", "created_at");

-- CreateIndex
CREATE INDEX "videochat_profiles_suspended_at_idx" ON "videochat_profiles"("suspended_at");

-- CreateIndex
CREATE INDEX "videochat_profiles_verification_status_verification_sent_at_idx" ON "videochat_profiles"("verification_status", "verification_sent_at");

-- CreateIndex
CREATE UNIQUE INDEX "videochat_push_subscriptions_endpoint_key" ON "videochat_push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "videochat_push_subscriptions_user_id_idx" ON "videochat_push_subscriptions"("user_id");

-- CreateIndex
CREATE INDEX "videochat_reports_status_created_at_idx" ON "videochat_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "videochat_reports_reported_id_created_at_idx" ON "videochat_reports"("reported_id", "created_at");

-- CreateIndex
CREATE INDEX "videochat_blocks_blocked_id_idx" ON "videochat_blocks"("blocked_id");

-- CreateIndex
CREATE INDEX "videochat_likes_to_id_idx" ON "videochat_likes"("to_id");

-- CreateIndex
CREATE INDEX "videochat_call_logs_started_at_idx" ON "videochat_call_logs"("started_at");

-- CreateIndex
CREATE INDEX "videochat_active_days_user_id_idx" ON "videochat_active_days"("user_id");

-- CreateIndex
CREATE INDEX "videochat_sanctions_user_id_created_at_idx" ON "videochat_sanctions"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "videochat_appeals_sanction_id_key" ON "videochat_appeals"("sanction_id");

-- CreateIndex
CREATE INDEX "videochat_appeals_status_created_at_idx" ON "videochat_appeals"("status", "created_at");

-- CreateIndex
CREATE INDEX "videochat_appeals_user_id_idx" ON "videochat_appeals"("user_id");

-- CreateIndex
CREATE INDEX "swipe_profiles_verification_status_verification_sent_at_idx" ON "swipe_profiles"("verification_status", "verification_sent_at");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_photos_ref_key" ON "swipe_photos"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_photos_storage_key_key" ON "swipe_photos"("storage_key");

-- CreateIndex
CREATE INDEX "swipe_photos_status_created_at_idx" ON "swipe_photos"("status", "created_at");

-- CreateIndex
CREATE INDEX "swipe_photos_owner_id_created_at_idx" ON "swipe_photos"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "swipe_votes_voter_id_owner_id_like_idx" ON "swipe_votes"("voter_id", "owner_id", "like");

-- CreateIndex
CREATE INDEX "swipe_votes_owner_id_created_at_idx" ON "swipe_votes"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "swipe_matches_user_b_id_idx" ON "swipe_matches"("user_b_id");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_matches_user_a_id_user_b_id_key" ON "swipe_matches"("user_a_id", "user_b_id");

-- CreateIndex
CREATE INDEX "swipe_messages_match_id_created_at_idx" ON "swipe_messages"("match_id", "created_at");

-- CreateIndex
CREATE INDEX "swipe_reports_status_created_at_idx" ON "swipe_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "swipe_reports_reported_id_idx" ON "swipe_reports"("reported_id");

-- CreateIndex
CREATE INDEX "swipe_blocks_blocked_id_idx" ON "swipe_blocks"("blocked_id");

-- CreateIndex
CREATE INDEX "swipe_takedowns_status_created_at_idx" ON "swipe_takedowns"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "swipe_push_subscriptions_endpoint_key" ON "swipe_push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "swipe_push_subscriptions_user_id_idx" ON "swipe_push_subscriptions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "error_groups_fingerprint_key" ON "error_groups"("fingerprint");

-- CreateIndex
CREATE INDEX "error_groups_resolved_at_last_seen_at_idx" ON "error_groups"("resolved_at", "last_seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_profiles_nickname_key" ON "cruising_profiles"("nickname");

-- CreateIndex
CREATE INDEX "cruising_profiles_verification_status_verification_sent_at_idx" ON "cruising_profiles"("verification_status", "verification_sent_at");

-- CreateIndex
CREATE INDEX "cruising_profiles_reminder_months_idx" ON "cruising_profiles"("reminder_months");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_spots_slug_key" ON "cruising_spots"("slug");

-- CreateIndex
CREATE INDEX "cruising_spots_status_lat_idx" ON "cruising_spots"("status", "lat");

-- CreateIndex
CREATE INDEX "cruising_spots_tags_idx" ON "cruising_spots" USING GIN ("tags");

-- CreateIndex
CREATE INDEX "cruising_spots_country_code_city_slug_status_idx" ON "cruising_spots"("country_code", "city_slug", "status");

-- CreateIndex
CREATE INDEX "cruising_spots_created_by_id_created_at_idx" ON "cruising_spots"("created_by_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_reviews_spot_id_status_created_at_idx" ON "cruising_reviews"("spot_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "cruising_reviews_user_id_updated_at_idx" ON "cruising_reviews"("user_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_reviews_spot_id_user_id_key" ON "cruising_reviews"("spot_id", "user_id");

-- CreateIndex
CREATE INDEX "cruising_reports_status_created_at_idx" ON "cruising_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "cruising_reports_reporter_id_created_at_idx" ON "cruising_reports"("reporter_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_reports_reported_id_idx" ON "cruising_reports"("reported_id");

-- CreateIndex
CREATE INDEX "cruising_reports_spot_id_idx" ON "cruising_reports"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_reports_review_id_idx" ON "cruising_reports"("review_id");

-- CreateIndex
CREATE INDEX "cruising_reports_media_id_idx" ON "cruising_reports"("media_id");

-- CreateIndex
CREATE INDEX "cruising_reports_meetup_id_idx" ON "cruising_reports"("meetup_id");

-- CreateIndex
CREATE INDEX "cruising_reports_safety_alert_id_idx" ON "cruising_reports"("safety_alert_id");

-- CreateIndex
CREATE INDEX "cruising_reports_room_message_id_idx" ON "cruising_reports"("room_message_id");

-- CreateIndex
CREATE INDEX "cruising_reports_reviewed_at_idx" ON "cruising_reports"("reviewed_at");

-- CreateIndex
CREATE INDEX "cruising_takedowns_status_created_at_idx" ON "cruising_takedowns"("status", "created_at");

-- CreateIndex
CREATE INDEX "cruising_takedowns_spot_id_idx" ON "cruising_takedowns"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_takedowns_media_id_idx" ON "cruising_takedowns"("media_id");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_media_ref_key" ON "cruising_media"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_media_storage_key_key" ON "cruising_media"("storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_media_poster_key_key" ON "cruising_media"("poster_key");

-- CreateIndex
CREATE INDEX "cruising_media_owner_id_position_idx" ON "cruising_media"("owner_id", "position");

-- CreateIndex
CREATE INDEX "cruising_media_owner_id_created_at_idx" ON "cruising_media"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_media_reviewed_at_created_at_idx" ON "cruising_media"("reviewed_at", "created_at");

-- CreateIndex
CREATE INDEX "cruising_media_status_idx" ON "cruising_media"("status");

-- CreateIndex
CREATE INDEX "cruising_check_ins_spot_id_expires_at_idx" ON "cruising_check_ins"("spot_id", "expires_at");

-- CreateIndex
CREATE INDEX "cruising_check_ins_user_id_created_at_idx" ON "cruising_check_ins"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_check_ins_expires_at_idx" ON "cruising_check_ins"("expires_at");

-- CreateIndex
CREATE INDEX "cruising_nickname_changes_user_id_changed_at_idx" ON "cruising_nickname_changes"("user_id", "changed_at");

-- CreateIndex
CREATE INDEX "cruising_nickname_changes_old_nickname_changed_at_idx" ON "cruising_nickname_changes"("old_nickname", "changed_at");

-- CreateIndex
CREATE INDEX "cruising_conversation_starts_user_id_created_at_idx" ON "cruising_conversation_starts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_conversations_user_b_id_idx" ON "cruising_conversations"("user_b_id");

-- CreateIndex
CREATE INDEX "cruising_conversations_last_message_at_idx" ON "cruising_conversations"("last_message_at");

-- CreateIndex
CREATE INDEX "cruising_conversations_starter_id_created_at_idx" ON "cruising_conversations"("starter_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_conversations_user_a_id_user_b_id_key" ON "cruising_conversations"("user_a_id", "user_b_id");

-- CreateIndex
CREATE INDEX "cruising_messages_conversation_id_created_at_idx" ON "cruising_messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_messages_sender_id_created_at_idx" ON "cruising_messages"("sender_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_messages_created_at_idx" ON "cruising_messages"("created_at");

-- CreateIndex
CREATE INDEX "cruising_blocks_blocked_id_idx" ON "cruising_blocks"("blocked_id");

-- CreateIndex
CREATE INDEX "cruising_favorites_spot_id_idx" ON "cruising_favorites"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_favorites_user_id_created_at_idx" ON "cruising_favorites"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_alerts_user_id_created_at_idx" ON "cruising_alerts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_alerts_spot_id_idx" ON "cruising_alerts"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_alerts_created_at_idx" ON "cruising_alerts"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_push_subscriptions_endpoint_key" ON "cruising_push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "cruising_push_subscriptions_user_id_created_at_idx" ON "cruising_push_subscriptions"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cruising_trusted_contacts_invite_token_hash_key" ON "cruising_trusted_contacts"("invite_token_hash");

-- CreateIndex
CREATE INDEX "cruising_trusted_contacts_user_id_created_at_idx" ON "cruising_trusted_contacts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_timers_user_id_ended_at_fired_at_idx" ON "cruising_timers"("user_id", "ended_at", "fired_at");

-- CreateIndex
CREATE INDEX "cruising_timers_ends_at_idx" ON "cruising_timers"("ends_at");

-- CreateIndex
CREATE INDEX "cruising_timers_spot_id_idx" ON "cruising_timers"("spot_id");

-- CreateIndex
CREATE INDEX "cruising_health_centers_country_code_city_slug_idx" ON "cruising_health_centers"("country_code", "city_slug");

-- CreateIndex
CREATE INDEX "cruising_health_centers_lat_lng_idx" ON "cruising_health_centers"("lat", "lng");

-- CreateIndex
CREATE INDEX "cruising_review_votes_user_id_idx" ON "cruising_review_votes"("user_id");

-- CreateIndex
CREATE INDEX "cruising_meetups_spot_id_status_starts_at_idx" ON "cruising_meetups"("spot_id", "status", "starts_at");

-- CreateIndex
CREATE INDEX "cruising_meetups_host_id_created_at_idx" ON "cruising_meetups"("host_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_meetups_ends_at_idx" ON "cruising_meetups"("ends_at");

-- CreateIndex
CREATE INDEX "cruising_meetup_attendees_user_id_idx" ON "cruising_meetup_attendees"("user_id");

-- CreateIndex
CREATE INDEX "cruising_trips_country_code_city_slug_ends_on_idx" ON "cruising_trips"("country_code", "city_slug", "ends_on");

-- CreateIndex
CREATE INDEX "cruising_trips_user_id_ends_on_idx" ON "cruising_trips"("user_id", "ends_on");

-- CreateIndex
CREATE INDEX "cruising_trips_ends_on_idx" ON "cruising_trips"("ends_on");

-- CreateIndex
CREATE INDEX "cruising_safety_alerts_spot_id_expires_at_idx" ON "cruising_safety_alerts"("spot_id", "expires_at");

-- CreateIndex
CREATE INDEX "cruising_safety_alerts_poster_id_created_at_idx" ON "cruising_safety_alerts"("poster_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_safety_alerts_expires_at_idx" ON "cruising_safety_alerts"("expires_at");

-- CreateIndex
CREATE INDEX "cruising_safety_votes_user_id_idx" ON "cruising_safety_votes"("user_id");

-- CreateIndex
CREATE INDEX "cruising_album_grants_grantee_id_idx" ON "cruising_album_grants"("grantee_id");

-- CreateIndex
CREATE INDEX "cruising_room_messages_country_code_city_slug_created_at_idx" ON "cruising_room_messages"("country_code", "city_slug", "created_at");

-- CreateIndex
CREATE INDEX "cruising_room_messages_user_id_created_at_idx" ON "cruising_room_messages"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_room_messages_created_at_idx" ON "cruising_room_messages"("created_at");

-- CreateIndex
CREATE INDEX "cruising_winks_sender_id_created_at_idx" ON "cruising_winks"("sender_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_winks_recipient_id_created_at_idx" ON "cruising_winks"("recipient_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_winks_created_at_idx" ON "cruising_winks"("created_at");

-- CreateIndex
CREATE INDEX "cruising_profile_views_viewed_id_seen_at_idx" ON "cruising_profile_views"("viewed_id", "seen_at");

-- CreateIndex
CREATE INDEX "cruising_profile_views_day_idx" ON "cruising_profile_views"("day");

-- CreateIndex
CREATE INDEX "cruising_notifications_user_id_created_at_idx" ON "cruising_notifications"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "cruising_notifications_user_id_group_key_idx" ON "cruising_notifications"("user_id", "group_key");

-- CreateIndex
CREATE INDEX "cruising_notifications_created_at_idx" ON "cruising_notifications"("created_at");

-- CreateIndex
CREATE INDEX "adult_verifications_status_sent_at_idx" ON "adult_verifications"("status", "sent_at");

-- CreateIndex
CREATE INDEX "adult_suspensions_user_id_created_at_idx" ON "adult_suspensions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "adult_banned_emails_email_hash_idx" ON "adult_banned_emails"("email_hash");

-- CreateIndex
CREATE INDEX "adult_banned_emails_expires_at_idx" ON "adult_banned_emails"("expires_at");

-- CreateIndex
CREATE INDEX "adult_suspension_reviews_status_idx" ON "adult_suspension_reviews"("status");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_codes" ADD CONSTRAINT "sso_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webauthn_challenges" ADD CONSTRAINT "webauthn_challenges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_change_tokens" ADD CONSTRAINT "email_change_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_profiles" ADD CONSTRAINT "videochat_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_push_subscriptions" ADD CONSTRAINT "videochat_push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_reports" ADD CONSTRAINT "videochat_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_reports" ADD CONSTRAINT "videochat_reports_reported_id_fkey" FOREIGN KEY ("reported_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_reports" ADD CONSTRAINT "videochat_reports_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_blocks" ADD CONSTRAINT "videochat_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_blocks" ADD CONSTRAINT "videochat_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_likes" ADD CONSTRAINT "videochat_likes_from_id_fkey" FOREIGN KEY ("from_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_likes" ADD CONSTRAINT "videochat_likes_to_id_fkey" FOREIGN KEY ("to_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_active_days" ADD CONSTRAINT "videochat_active_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_sanctions" ADD CONSTRAINT "videochat_sanctions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_sanctions" ADD CONSTRAINT "videochat_sanctions_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_appeals" ADD CONSTRAINT "videochat_appeals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_appeals" ADD CONSTRAINT "videochat_appeals_sanction_id_fkey" FOREIGN KEY ("sanction_id") REFERENCES "videochat_sanctions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videochat_appeals" ADD CONSTRAINT "videochat_appeals_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_profiles" ADD CONSTRAINT "swipe_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_photos" ADD CONSTRAINT "swipe_photos_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_photos" ADD CONSTRAINT "swipe_photos_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_votes" ADD CONSTRAINT "swipe_votes_voter_id_fkey" FOREIGN KEY ("voter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_votes" ADD CONSTRAINT "swipe_votes_photo_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "swipe_photos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_matches" ADD CONSTRAINT "swipe_matches_user_a_id_fkey" FOREIGN KEY ("user_a_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_matches" ADD CONSTRAINT "swipe_matches_user_b_id_fkey" FOREIGN KEY ("user_b_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_messages" ADD CONSTRAINT "swipe_messages_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "swipe_matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_messages" ADD CONSTRAINT "swipe_messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_reported_id_fkey" FOREIGN KEY ("reported_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_reports" ADD CONSTRAINT "swipe_reports_photo_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "swipe_photos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_blocks" ADD CONSTRAINT "swipe_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_blocks" ADD CONSTRAINT "swipe_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_takedowns" ADD CONSTRAINT "swipe_takedowns_photo_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "swipe_photos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_takedowns" ADD CONSTRAINT "swipe_takedowns_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "swipe_push_subscriptions" ADD CONSTRAINT "swipe_push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_profiles" ADD CONSTRAINT "cruising_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_spots" ADD CONSTRAINT "cruising_spots_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reviews" ADD CONSTRAINT "cruising_reviews_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reviews" ADD CONSTRAINT "cruising_reviews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_reported_id_fkey" FOREIGN KEY ("reported_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "cruising_reviews"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "cruising_media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_meetup_id_fkey" FOREIGN KEY ("meetup_id") REFERENCES "cruising_meetups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_safety_alert_id_fkey" FOREIGN KEY ("safety_alert_id") REFERENCES "cruising_safety_alerts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_reports" ADD CONSTRAINT "cruising_reports_room_message_id_fkey" FOREIGN KEY ("room_message_id") REFERENCES "cruising_room_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_takedowns" ADD CONSTRAINT "cruising_takedowns_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_takedowns" ADD CONSTRAINT "cruising_takedowns_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "cruising_media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_takedowns" ADD CONSTRAINT "cruising_takedowns_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_media" ADD CONSTRAINT "cruising_media_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_media" ADD CONSTRAINT "cruising_media_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_check_ins" ADD CONSTRAINT "cruising_check_ins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_check_ins" ADD CONSTRAINT "cruising_check_ins_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_nickname_changes" ADD CONSTRAINT "cruising_nickname_changes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_conversation_starts" ADD CONSTRAINT "cruising_conversation_starts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_conversations" ADD CONSTRAINT "cruising_conversations_user_a_id_fkey" FOREIGN KEY ("user_a_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_conversations" ADD CONSTRAINT "cruising_conversations_user_b_id_fkey" FOREIGN KEY ("user_b_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_messages" ADD CONSTRAINT "cruising_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "cruising_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_messages" ADD CONSTRAINT "cruising_messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_blocks" ADD CONSTRAINT "cruising_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_blocks" ADD CONSTRAINT "cruising_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_favorites" ADD CONSTRAINT "cruising_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_favorites" ADD CONSTRAINT "cruising_favorites_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_alerts" ADD CONSTRAINT "cruising_alerts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_alerts" ADD CONSTRAINT "cruising_alerts_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_push_subscriptions" ADD CONSTRAINT "cruising_push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_trusted_contacts" ADD CONSTRAINT "cruising_trusted_contacts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_timers" ADD CONSTRAINT "cruising_timers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_timers" ADD CONSTRAINT "cruising_timers_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_spot_hours" ADD CONSTRAINT "cruising_spot_hours_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_review_votes" ADD CONSTRAINT "cruising_review_votes_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "cruising_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_review_votes" ADD CONSTRAINT "cruising_review_votes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_meetups" ADD CONSTRAINT "cruising_meetups_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_meetups" ADD CONSTRAINT "cruising_meetups_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_meetup_attendees" ADD CONSTRAINT "cruising_meetup_attendees_meetup_id_fkey" FOREIGN KEY ("meetup_id") REFERENCES "cruising_meetups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_meetup_attendees" ADD CONSTRAINT "cruising_meetup_attendees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_trips" ADD CONSTRAINT "cruising_trips_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_safety_alerts" ADD CONSTRAINT "cruising_safety_alerts_spot_id_fkey" FOREIGN KEY ("spot_id") REFERENCES "cruising_spots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_safety_alerts" ADD CONSTRAINT "cruising_safety_alerts_poster_id_fkey" FOREIGN KEY ("poster_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_safety_votes" ADD CONSTRAINT "cruising_safety_votes_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "cruising_safety_alerts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_safety_votes" ADD CONSTRAINT "cruising_safety_votes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_album_grants" ADD CONSTRAINT "cruising_album_grants_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_album_grants" ADD CONSTRAINT "cruising_album_grants_grantee_id_fkey" FOREIGN KEY ("grantee_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_room_messages" ADD CONSTRAINT "cruising_room_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_winks" ADD CONSTRAINT "cruising_winks_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_winks" ADD CONSTRAINT "cruising_winks_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_profile_views" ADD CONSTRAINT "cruising_profile_views_viewer_id_fkey" FOREIGN KEY ("viewer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_profile_views" ADD CONSTRAINT "cruising_profile_views_viewed_id_fkey" FOREIGN KEY ("viewed_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cruising_notifications" ADD CONSTRAINT "cruising_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_verifications" ADD CONSTRAINT "adult_verifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_verifications" ADD CONSTRAINT "adult_verifications_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_suspensions" ADD CONSTRAINT "adult_suspensions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_suspensions" ADD CONSTRAINT "adult_suspensions_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_suspensions" ADD CONSTRAINT "adult_suspensions_lifted_by_id_fkey" FOREIGN KEY ("lifted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_suspension_reviews" ADD CONSTRAINT "adult_suspension_reviews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adult_suspension_reviews" ADD CONSTRAINT "adult_suspension_reviews_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

