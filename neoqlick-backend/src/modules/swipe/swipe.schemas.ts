import { z } from 'zod';
import { COUNTRIES, type Country } from '../../common/countries.js';
import { localeSchema } from '../../common/schemas/common.schemas.js';
import { SUSPENSION_CATEGORIES } from '../adult/adult.rules.js';
import {
  INTERESTS,
  MAX_INTERESTS,
  SUSPENSION_DURATIONS,
  type Interest,
} from '../videochat/videochat.schemas.js';

export { COUNTRIES, INTERESTS, MAX_INTERESTS, SUSPENSION_DURATIONS, type Country, type Interest };
export { suspensionEnd, type SuspensionDuration } from '../videochat/videochat.schemas.js';
/** Same shape as the video chat's: a browser's PushSubscription.toJSON() and its language. */
export {
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  type PushSubscriptionInput,
  type PushUnsubscribeInput,
} from '../videochat/videochat.schemas.js';

/** Version of Swipe's rules (see `common/terms-versions`). */
export { SWIPE_TERMS_VERSION } from '../../common/terms-versions.js';

/**
 * The first version of the rules that say the age and the country are shown on cards and profile
 * pages. A person who accepted an older one never agreed to it: both are hidden for them. A
 * constant of its own: a later version of the rules does not move it.
 */
export const AGE_SHOWN_SINCE = '2026-12-01.2';

/** Photos a person can have that aren't rejected or removed (live, or old ones still pending). */
export const MAX_PHOTOS = 10;
/** Photos in the private album (only matches see them), on top of `MAX_PHOTOS`. */
export const MAX_ALBUM_PHOTOS = 5;
/** Uploads (photos and verification photos) per account and day. */
export const UPLOADS_PER_DAY = 10;
/** Reports per account and day. */
export const REPORTS_PER_DAY = 20;
/** Profile pages a member may open per minute and per day (against going through names). */
export const PEOPLE_PER_MINUTE = 30;
export const PEOPLE_PER_DAY = 300;
/** Names a member may look up that find nobody, per day: the one count that is kept. */
export const PROFILE_MISSES_PER_DAY = 20;
/** Largest upload accepted, in bytes. The website sends them smaller (about 1 MB). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Cards sent at once. */
export const DECK_SIZE = 10;
/** Messages of a match's chat kept with a report about it. */
export const TRANSCRIPT_LINES = 30;
/** "Love" votes per account and day. */
export const SUPER_LIKES_PER_DAY = 3;
/** A vote can be undone this long after it was made (and only when it made no match). */
export const UNDO_WINDOW_MS = 10 * 60 * 1000;
/** A pass brings the person back to the deck after this long. */
export const PASS_RETURNS_MS = 30 * 24 * 60 * 60 * 1000;
/** Photos shown on a card: a person never has more public ones (MAX_PHOTOS). */
export const CARD_PHOTOS = 10;
/** Contact details are refused in a chat until each person has sent this many messages. */
export const SAFE_CHAT_MESSAGES = 5;
export const MIN_AGE_FILTER = 18;
export const MAX_AGE_FILTER = 99;

export const GENDERS = ['WOMAN', 'MAN', 'NONBINARY'] as const;
export const genderSchema = z.enum(GENDERS);
export type Gender = z.infer<typeof genderSchema>;

export const REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'STOLEN',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;
export const reportReasonSchema = z.enum(REPORT_REASONS);
export type ReportReason = z.infer<typeof reportReasonSchema>;
/** A photo reported for one of these is hidden at once, until the team reviews it. */
export const HIDE_AT_ONCE: readonly ReportReason[] = ['MINOR', 'NON_CONSENSUAL', 'STOLEN'];

/** Reasons a removal request can give (anyone, without an account). */
export const TAKEDOWN_REASONS = ['MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL', 'OTHER'] as const;

export const onboardingSchema = z.object({
  acceptTerms: z.literal(true),
  /**
   * Explicit consent to special category data (sex life and sexual orientation, GDPR art. 9.2.a),
   * which names the safety measures shared by Neoqlick's 18+ apps.
   */
  consentSpecialData: z.literal(true),
  termsVersion: z.string().min(1).max(40),
});
export type OnboardingInput = z.infer<typeof onboardingSchema>;

export const profileSchema = z.object({
  /** Saved on the account and every app profile; omitted: unchanged, null: cleared. */
  gender: genderSchema.nullable().optional(),
  seeking: z
    .array(genderSchema)
    .max(3)
    .transform((list) => [...new Set(list)]),
  interests: z
    .array(z.enum(INTERESTS))
    .max(MAX_INTERESTS)
    .transform((list) => [...new Set(list)]),
  bio: z
    .string()
    .trim()
    .max(160)
    .transform((value) => value || null)
    .nullable()
    .default(null),
  country: z.enum(COUNTRIES).nullable().optional(),
  ageMin: z.number().int().min(MIN_AGE_FILTER).max(MAX_AGE_FILTER).default(MIN_AGE_FILTER),
  ageMax: z.number().int().min(MIN_AGE_FILTER).max(MAX_AGE_FILTER).default(MAX_AGE_FILTER),
  sameCountry: z.boolean().default(false),
  emailAlerts: z.boolean().default(true),
  blurPhotos: z.boolean().default(false),
});
export type SwipeProfileInput = z.infer<typeof profileSchema>;

/**
 * `PATCH /swipe/profile`: one section of the profile, additive. Every field is optional and
 * has no default: absent is unchanged, `null` clears only the sentence. Gender, country, username
 * and age are the account's, so they are not here: an unknown field is a 400.
 */
export const profilePatchSchema = z
  .strictObject({
    bio: z
      .string()
      .trim()
      .max(160)
      .transform((value) => value || null)
      .nullable()
      .optional(),
    seeking: z
      .array(genderSchema)
      .max(3)
      .transform((list) => [...new Set(list)])
      .optional(),
    interests: z
      .array(z.enum(INTERESTS))
      .max(MAX_INTERESTS)
      .transform((list) => [...new Set(list)])
      .optional(),
    ageMin: z.number().int().min(MIN_AGE_FILTER).max(MAX_AGE_FILTER).optional(),
    ageMax: z.number().int().min(MIN_AGE_FILTER).max(MAX_AGE_FILTER).optional(),
    sameCountry: z.boolean().optional(),
    emailAlerts: z.boolean().optional(),
    blurPhotos: z.boolean().optional(),
    /** Let the people I talk to call me (a person's own privacy setting, on by default). */
    callsOn: z.boolean().optional(),
    /** Save my ended Flashes to a private archive: new Flashes only, the old stay. */
    keepArchive: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    // Both or none: the range is one value, never half of one.
    if ((value.ageMin === undefined) !== (value.ageMax === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [value.ageMin === undefined ? 'ageMin' : 'ageMax'],
        message: 'Send the age range whole: ageMin and ageMax together',
      });
    } else if (
      value.ageMin !== undefined &&
      value.ageMax !== undefined &&
      value.ageMin > value.ageMax
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ageMin'],
        message: 'The youngest age cannot be above the oldest',
      });
    }
  });
export type SwipeProfilePatch = z.infer<typeof profilePatchSchema>;

/** The multipart fields sent with a photo: the uploader confirms it is them and they agree. */
export const uploadFieldsSchema = z.object({
  consent: z.literal('true'),
  /** "true" puts the photo in the private album. */
  album: z.enum(['true', 'false']).default('false'),
});
export type UploadFields = z.infer<typeof uploadFieldsSchema>;

const finite = z.number().refine(Number.isFinite);
/** Fractions 0 to 1 of the rotated image, top left origin; a hair over 1 is rounding. */
export const cropSchema = z
  .object({
    x: finite.min(0),
    y: finite.min(0),
    w: finite.positive(),
    h: finite.positive(),
  })
  .refine((c) => c.x + c.w <= 1.001 && c.y + c.h <= 1.001, {
    message: 'The crop must lie inside the image',
  });

/** `crop` arrives as a JSON string in the multipart form; bad JSON or bad numbers are a 400. */
export const cropFieldSchema = z
  .string()
  .max(200)
  .transform((raw, ctx) => {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      ctx.issues.push({ code: 'custom', message: 'crop must be JSON', input: raw });
      return z.NEVER;
    }
    const parsed = cropSchema.safeParse(json);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.issues.push({ code: 'custom', message: issue.message, input: raw, path: issue.path });
      }
      return z.NEVER;
    }
    return parsed.data;
  });

/** A profile photo's fields: the common ones and the optional 3:4 `crop`. */
export const photoUploadFieldsSchema = uploadFieldsSchema.extend({
  /** No longer required; an old website still sends it, and it is ignored. */
  consent: z.string().optional(),
  crop: cropFieldSchema.optional(),
  /** The id of one's own photo that still carries the old mark and is replaced by this one. */
  replaces: z.uuid().optional(),
});
export type PhotoUploadFields = z.infer<typeof photoUploadFieldsSchema>;

export const photoUpdateSchema = z
  .object({
    album: z.boolean().optional(),
    /** Pin/unpin a LIVE album photo as a highlight (Destacada). */
    highlight: z.boolean().optional(),
  })
  .refine((v) => v.album !== undefined || v.highlight !== undefined, {
    message: 'Send album or highlight to update',
  });
export type PhotoUpdateInput = z.infer<typeof photoUpdateSchema>;

export const voteSchema = z.object({
  photoId: z.uuid(),
  like: z.boolean(),
  /** A "love" (a like the owner is told about). */
  superLike: z.boolean().default(false),
});
export type VoteInput = z.infer<typeof voteSchema>;

/**
 * `flashId`: the partner's Flash this message answers; absent for any other. `liveId`: a Live shared
 * in the chat, alone: with it there is no `text` and no `flashId`; without it `text` is required.
 */
export const messageSchema = z
  .object({
    text: z.string().trim().min(1).max(1000).optional(),
    flashId: z.uuid().optional(),
    liveId: z.uuid().optional(),
  })
  .refine((body) =>
    body.liveId === undefined
      ? body.text !== undefined
      : body.text === undefined && body.flashId === undefined,
  );
export type MessageInput = z.infer<typeof messageSchema>;

export const messagesQuerySchema = z.object({ after: z.iso.datetime({ offset: true }).optional() });
export type MessagesQuery = z.infer<typeof messagesQuerySchema>;

export const reportSchema = z
  .object({
    photoId: z.uuid().optional(),
    matchId: z.uuid().optional(),
    flashId: z.uuid().optional(),
    availabilityId: z.uuid().optional(),
    liveId: z.uuid().optional(),
    /** A comment of that Live (a moderator's report of it): only with `liveId`. */
    commentId: z.uuid().optional(),
    reason: reportReasonSchema,
    details: z.string().trim().max(1000).optional(),
    /** Optional "Also block this person" for Flash, Now and Live reports; unticked by default. */
    block: z.boolean().optional(),
  })
  .refine(
    (value) =>
      (value.photoId ? 1 : 0) +
        (value.matchId ? 1 : 0) +
        (value.flashId ? 1 : 0) +
        (value.availabilityId ? 1 : 0) +
        (value.liveId ? 1 : 0) ===
      1,
    { message: 'Report a photo, a match, a Flash, a Now card or a Live stream, one of them' },
  )
  .refine((value) => value.commentId === undefined || value.liveId !== undefined, {
    message: 'A comment is reported with its Live stream',
  });
export type ReportInput = z.infer<typeof reportSchema>;

/** `:username` of a profile page: any text of a sane size; what is no name is a 404 like any other. */
export const usernameParamSchema = z.object({ username: z.string().min(1).max(100) });
export type UsernameParam = z.infer<typeof usernameParamSchema>;

/**
 * Block from a profile, a card or a Flash: the photo on screen, the match, or the Flash (its author,
 * when it was served to me; with `viewerRef`, a person of my own Flash's list). One of the three.
 */
export const blockPersonSchema = z
  .object({
    photoId: z.uuid().optional(),
    matchId: z.uuid().optional(),
    flashId: z.uuid().optional(),
    /** A Destacado the caller may see now: blocks its author. */
    highlightId: z.uuid().optional(),
    viewerRef: z
      .string()
      .regex(/^[0-9a-f]{24}$/)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.photoId ? 1 : 0) +
        (value.matchId ? 1 : 0) +
        (value.flashId ? 1 : 0) +
        (value.highlightId ? 1 : 0) ===
      1,
    { message: 'Block by a photo, a match, a Flash or a Destacado, one of them' },
  )
  .refine((value) => !value.viewerRef || !!value.flashId, {
    message: 'A viewer reference goes with its Flash',
  });
export type BlockPersonInput = z.infer<typeof blockPersonSchema>;

/** "ABC-123", "#abc123", "abc 123" → "ABC123". */
export function normalizeRef(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const takedownSchema = z.object({
  email: z.email().max(254),
  photoRef: z.string().trim().max(40).optional(),
  reason: z.enum(TAKEDOWN_REASONS),
  details: z.string().trim().min(10).max(2000),
  locale: localeSchema.default('es'),
  /** Honeypot: people never fill it in. */
  website: z.string().max(200).optional(),
});
export type TakedownInput = z.infer<typeof takedownSchema>;

// ---- Admin ---------------------------------------------------------------------------------------

export const photosQuerySchema = z.object({
  status: z.enum(['PENDING', 'LIVE', 'REJECTED', 'HIDDEN']).default('LIVE'),
});
export type PhotosQuery = z.infer<typeof photosQuerySchema>;

export const verificationDecisionSchema = z.object({
  outcome: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(300).optional(),
});
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;

export const rejectPhotoSchema = z.object({
  reason: z.string().trim().min(1).max(300),
  /** Adds the image to the blocked list, so the same image can't be uploaded again. */
  block: z.boolean().default(false),
});
export type RejectPhotoInput = z.infer<typeof rejectPhotoSchema>;

export const reportsQuerySchema = z.object({
  status: z.enum(['OPEN', 'DISMISSED', 'ACTIONED', 'EXPIRED']).default('OPEN'),
});
export type ReportsQuery = z.infer<typeof reportsQuerySchema>;

export const reportActionSchema = z.object({
  /** Removes the reported photo for good (its file is deleted). */
  removePhoto: z.boolean().default(false),
  /** Removes the reported Flash (serious reasons keep its file privately for 30 days). */
  removeFlash: z.boolean().optional(),
  /** With removePhoto or removeFlash: blocks re-uploads of the same image. */
  blockImage: z.boolean().default(false),
  /** Suspends the reported person; null: no suspension. */
  suspend: z.enum(SUSPENSION_DURATIONS).nullable().default(null),
  /** The suspension's category; the report's reason when left out. */
  category: z.enum(SUSPENSION_CATEGORIES).optional(),
});
export type ReportActionInput = z.infer<typeof reportActionSchema>;

export const takedownsQuerySchema = z.object({
  status: z.enum(['OPEN', 'REMOVED', 'CLOSED']).default('OPEN'),
});
export type TakedownsQuery = z.infer<typeof takedownsQuerySchema>;

export const takedownDecisionSchema = z.object({
  /** True: the photo is removed for good and its image blocked. False: nothing to remove. */
  remove: z.boolean(),
  response: z.string().trim().max(2000).optional(),
});
export type TakedownDecision = z.infer<typeof takedownDecisionSchema>;

export const suspendUserSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  duration: z.enum(SUSPENSION_DURATIONS),
  /** Required: MINOR, NON_CONSENSUAL and ILLEGAL apply in the three 18+ apps. */
  category: z.enum(SUSPENSION_CATEGORIES),
});
export type SuspendUserInput = z.infer<typeof suspendUserSchema>;

export const userIdParamSchema = z.object({ userId: z.uuid() });
export type UserIdParam = z.infer<typeof userIdParamSchema>;
