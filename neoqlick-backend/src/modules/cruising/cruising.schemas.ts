import { z } from 'zod';
import {
  accountLocaleSchema,
  paginationSchema,
  slugSchema,
} from '../../common/schemas/common.schemas.js';
import { PLACE_COUNTRIES } from '../../common/countries.js';
import { COUNTRIES, SAFE_CHAT_MESSAGES, TRANSCRIPT_LINES } from '../swipe/swipe.schemas.js';
import { SUSPENSION_CATEGORIES } from '../adult/adult.rules.js';
import { SUSPENSION_DURATIONS } from '../videochat/videochat.schemas.js';
import { SPOT_TAGS } from './cruising-insights.rules.js';
import { MEDIA_ALBUMS } from './cruising-media.rules.js';
import { ROOM_MESSAGE_MAX } from './cruising-rooms.rules.js';
import { parseBbox, parsePageCursor } from './cruising.rules.js';

export { COUNTRIES, SAFE_CHAT_MESSAGES, SUSPENSION_DURATIONS, TRANSCRIPT_LINES };
export { suspensionEnd, type SuspensionDuration } from '../videochat/videochat.schemas.js';

/** Reports per account and day. */
export const REPORTS_PER_DAY = 20;
/** Spots the map returns for one box. */
export const MAX_SPOTS_IN_BOX = 500;
/** Spots of a city page. */
export const MAX_SPOTS_IN_CITY = 200;
/** Rows of the team's lists. */
export const ADMIN_LIST_LIMIT = 200;
/** Longest message. */
export const MAX_MESSAGE_LENGTH = 1000;
/** Messages a conversation shows at once. */
export const MESSAGES_PAGE = 100;
/** Cap on the blocks and conversations a list returns. */
export const MAX_LIST_ROWS = 200;
/** Places and spots a search answers, of each. */
export const SEARCH_LIMIT = 8;
/** Active spots one box of the map answers (a box is rarely this busy). */
export const MAX_ACTIVE_IN_BOX = 500;

export const SPOT_TYPES = [
  'BEACH',
  'PARK',
  'FOREST',
  'REST_AREA',
  'SAUNA',
  'BAR_CLUB',
  'CINEMA',
  'OTHER',
] as const;
export const spotTypeSchema = z.enum(SPOT_TYPES);
export type SpotType = z.infer<typeof spotTypeSchema>;

export const SPOT_STATUSES = ['PENDING', 'LIVE', 'REJECTED', 'HIDDEN', 'REMOVED'] as const;
export type SpotStatus = (typeof SPOT_STATUSES)[number];

export const REPORT_REASONS = [
  'MINOR',
  'ILLEGAL',
  'DANGER',
  'WRONG_INFO',
  'HARASSMENT',
  'SPAM',
  'OTHER',
  /** Someone who appears didn't agree (media and profiles only). */
  'NON_CONSENSUAL',
  /** Not the member's own photo or video (media and profiles only). */
  'STOLEN',
] as const;
export const reportReasonSchema = z.enum(REPORT_REASONS);
export type ReportReason = z.infer<typeof reportReasonSchema>;
/** A spot or review reported for one of these is hidden at once, until the team reviews it. */
export const HIDE_AT_ONCE: readonly ReportReason[] = ['MINOR', 'ILLEGAL'];

/** Reasons a removal request can give (anyone, without an account). */
export const TAKEDOWN_REASONS = [
  'MINOR',
  'ILLEGAL',
  'NON_CONSENSUAL',
  'STOLEN',
  'DANGER',
  'OTHER',
] as const;

export const onboardingSchema = z.object({
  acceptTerms: z.literal(true),
  /** Explicit consent to special category data (sexual orientation and sex life, GDPR art. 9.2.a). */
  consentSpecialData: z.literal(true),
  termsVersion: z.string().min(1).max(40),
});
export type OnboardingInput = z.infer<typeof onboardingSchema>;

export const LOOKING_FOR = ['CHAT', 'FRIENDS', 'DATES', 'FUN', 'GROUP'] as const;
export const lookingForSchema = z.enum(LOOKING_FOR);
export type LookingFor = z.infer<typeof lookingForSchema>;

/** 3-20 characters of a-z, 0-9 and `_`, lower-cased on save. */
export const NICKNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

/** A nickname someone looks up: anything unknown is a 404, not a 400. */
export const nicknameLookupSchema = z.string().trim().toLowerCase().min(1).max(40);

export const nicknameParamSchema = z.object({ nickname: nicknameLookupSchema });
export type NicknameParam = z.infer<typeof nicknameParamSchema>;

/** The email switch, bio, country, what I look for and the age switch. The name is the account's. */
export const profileSchema = z.object({
  emailAlerts: z.boolean().optional(),
  /** Let the people I talk to call me (a person's own privacy setting, on by default). */
  callsOn: z.boolean().optional(),
  bio: z.string().trim().max(160).optional(),
  country: z.enum(COUNTRIES).nullable().optional(),
  lookingFor: z
    .array(lookingForSchema)
    .max(LOOKING_FOR.length)
    .transform((list) => [...new Set(list)])
    .optional(),
  showAge: z.boolean().optional(),
  /** Push alerts for favourites, and the daily email about them. */
  favoriteAlerts: z.boolean().optional(),
  favoriteEmails: z.boolean().optional(),
  /** The onboarding tour finished or skipped (true) or reopened (false). */
  onboardingDone: z.boolean().optional(),
});
export type ProfileInput = z.infer<typeof profileSchema>;

// ---- Spots ---------------------------------------------------------------------------------------

const spotShape = {
  name: z.string().trim().min(2).max(80),
  type: spotTypeSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  countryCode: z.enum(PLACE_COUNTRIES),
  city: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(1000),
};
const bestTimesField = z.string().trim().max(200).nullable();

/** What a spot offers or is like. */
export const spotTagSchema = z.enum(SPOT_TAGS);
export type SpotTagValue = z.infer<typeof spotTagSchema>;
/** Any of the tags, each once (in the list's order). */
export const spotTagsField = z
  .array(spotTagSchema)
  .max(SPOT_TAGS.length * 2)
  .transform((list) => SPOT_TAGS.filter((tag) => list.includes(tag)));
const openingHoursField = z.string().trim().max(200).nullable();
const tipsField = z.string().trim().max(500).nullable();

export const spotSchema = z.object({
  ...spotShape,
  bestTimes: bestTimesField.optional(),
  tags: spotTagsField.optional(),
  openingHours: openingHoursField.optional(),
  tips: tipsField.optional(),
});
export type SpotInput = z.infer<typeof spotSchema>;

/** Any of the fields of a spot (the proposer's edit and the team's correction). */
export const spotPatchSchema = z
  .object({
    ...spotShape,
    bestTimes: bestTimesField,
    tags: spotTagsField,
    openingHours: openingHoursField,
    tips: tipsField,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to change' });
export type SpotPatch = z.infer<typeof spotPatchSchema>;

/**
 * The team's correction of a spot: the proposer's fields, a description that may be empty (the
 * service refuses that for a spot that is not from OpenStreetMap) and `website: null`, which hides
 * an imported spot's website.
 */
export const adminSpotPatchSchema = z
  .object({
    ...spotShape,
    description: z.string().trim().max(1000),
    bestTimes: bestTimesField,
    tags: spotTagsField,
    openingHours: openingHoursField,
    tips: tipsField,
    website: z.null(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to change' });
export type AdminSpotPatch = z.infer<typeof adminSpotPatchSchema>;

/** `minLng,minLat,maxLng,maxLat`, checked by `parseBbox`. */
const bboxField = z.string().transform((value, ctx) => {
  const box = parseBbox(value);
  if (!box) {
    ctx.addIssue({
      code: 'custom',
      message:
        'bbox is minLng,minLat,maxLng,maxLat with minLng < maxLng, minLat < maxLat, longitudes -180..180 and latitudes -90..90',
    });
    return z.NEVER;
  }
  return box;
});

export const bboxQuerySchema = z.object({
  bbox: bboxField,
  type: spotTypeSchema.optional(),
  /** Only spots rated at least this (spots with no rating are left out). */
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  /** `NUDIST,PARKING`: only spots with all of them. */
  tags: z
    .string()
    .max(300)
    .transform((value) =>
      value
        .split(',')
        .map((tag) => tag.trim().toUpperCase())
        .filter((tag) => tag !== ''),
    )
    .pipe(spotTagsField)
    .optional(),
});
export type BboxQuery = z.infer<typeof bboxQuerySchema>;

/** The active spots of a box of the map (the same grid as `/cruising/spots`). */
export const activeQuerySchema = z.object({ bbox: bboxField });
export type ActiveQuery = z.infer<typeof activeQuerySchema>;

/** A search by text, 2-60 characters (accents and case are ignored by the query). */
export const searchQuerySchema = z.object({ q: z.string().trim().min(2).max(60) });
export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const placeParamsSchema = z.object({
  countryCode: z
    .string()
    .regex(/^[A-Za-z]{2}$/)
    .transform((value) => value.toUpperCase()),
  citySlug: slugSchema,
});
export type PlaceParams = z.infer<typeof placeParamsSchema>;

// ---- Reviews and reports -------------------------------------------------------------------------

export const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((value) => value || null),
});
export type ReviewInput = z.infer<typeof reviewSchema>;

export const reviewsQuerySchema = paginationSchema;
export type ReviewsQuery = z.infer<typeof reviewsQuerySchema>;

export const reportSchema = z
  .object({
    spotId: z.uuid().optional(),
    reviewId: z.uuid().optional(),
    /** A profile. */
    nickname: nicknameLookupSchema.optional(),
    /** A conversation I am in; its last messages are saved with the report. */
    conversationId: z.uuid().optional(),
    /** A photo or video. */
    mediaId: z.uuid().optional(),
    /** A meetup or a safety alert. */
    meetupId: z.uuid().optional(),
    alertId: z.uuid().optional(),
    /** A city room's message; its text is saved with the report. */
    roomMessageId: z.uuid().optional(),
    reason: reportReasonSchema,
    details: z.string().trim().max(1000).optional(),
  })
  .refine(
    (value) =>
      [
        value.spotId,
        value.reviewId,
        value.nickname,
        value.conversationId,
        value.mediaId,
        value.meetupId,
        value.alertId,
        value.roomMessageId,
      ].filter(Boolean).length === 1,
    {
      message:
        'Report a spot, a review, a profile, a conversation, a photo or video, a meetup, an alert or a room message, one of them',
    },
  )
  .refine((value) => value.reason !== 'WRONG_INFO' || !!value.details, {
    message: 'Say what is wrong',
    path: ['details'],
  });
export type ReportInput = z.infer<typeof reportSchema>;

export const takedownSchema = z.object({
  email: z.email().max(254),
  /** A link ending in `/spots/<slug>`, or the slug. */
  spotLink: z.string().trim().max(300).optional(),
  /** The reference shown on a photo or video (8 characters). */
  mediaRef: z.string().trim().max(20).optional(),
  reason: z.enum(TAKEDOWN_REASONS),
  details: z.string().trim().min(10).max(2000),
  locale: accountLocaleSchema.default('en'),
  /** Honeypot: people never fill it in. */
  website: z.string().max(200).optional(),
});
export type TakedownInput = z.infer<typeof takedownSchema>;

// ---- Check-ins, conversations, blocks --------------------------------------------------

export const CHECK_IN_HOURS = [1, 2, 3] as const;

export const checkInSchema = z.object({
  spotId: z.uuid(),
  hours: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  anonymous: z.boolean().default(false),
});
export type CheckInInput = z.infer<typeof checkInSchema>;

export const openConversationSchema = z.object({ nickname: nicknameLookupSchema });
export type OpenConversationInput = z.infer<typeof openConversationSchema>;

export const messageSchema = z.object({ text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH) });
export type MessageInput = z.infer<typeof messageSchema>;

export const messagesQuerySchema = z.object({ after: z.iso.datetime({ offset: true }).optional() });
export type MessagesQuery = z.infer<typeof messagesQuerySchema>;

/** The highest place an item can be moved to: a technical bound, an album has no highest size. */
export const MEDIA_POSITION_MAX = 100_000;

/** The `nextCursor` of a page, as the API wrote it: a real date and a real id, nothing else. */
export const pageCursorSchema = z
  .string()
  .max(80)
  .refine((value) => parsePageCursor(value) !== null, 'Invalid page');

/** A page of a list: `after` is the `nextCursor` of the previous one. */
export const pageQuerySchema = z.object({ after: pageCursorSchema.optional() });
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const blockSchema = z.object({ nickname: nicknameLookupSchema });
export type BlockInput = z.infer<typeof blockSchema>;

// ---- Favourites and notifications -----------------------------------------

export const spotIdParamSchema = z.object({ spotId: z.uuid() });
export type SpotIdParam = z.infer<typeof spotIdParamSchema>;

/** A device's Web Push subscription (`PushSubscription.toJSON()`); the language is the account's. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2_000),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({ endpoint: z.string().min(1).max(2_000) });
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;

// ---- Admin ---------------------------------------------------------------------------------------

export const adminSpotsQuerySchema = z.object({
  status: z.enum(SPOT_STATUSES).default('PENDING'),
  q: z.string().trim().max(100).optional(),
});
export type AdminSpotsQuery = z.infer<typeof adminSpotsQuerySchema>;

/** A team spot: a proposal's fields, LIVE at once unless `publish` is false. */
export const adminSpotSchema = spotSchema.extend({ publish: z.boolean().default(true) });
export type AdminSpotInput = z.infer<typeof adminSpotSchema>;

/** The largest file an import takes, in bytes of UTF-8. */
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
/** The most rows an import takes. */
export const IMPORT_MAX_ROWS = 500;
/** The JSON body of an import: the file's text escaped in JSON, with room to spare. */
export const IMPORT_BODY_LIMIT = 3 * IMPORT_MAX_BYTES;

export const importSpotsSchema = z.object({
  format: z.enum(['csv', 'geojson']),
  content: z
    .string()
    .min(1)
    .refine((value) => Buffer.byteLength(value, 'utf8') <= IMPORT_MAX_BYTES, {
      message: 'The file can be up to 2 MB',
    }),
  publish: z.boolean().default(true),
  dryRun: z.boolean().default(false),
});
export type ImportSpotsInput = z.infer<typeof importSpotsSchema>;

export const rejectSpotSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export type RejectSpotInput = z.infer<typeof rejectSpotSchema>;

export const reportsQuerySchema = z.object({
  status: z.enum(['OPEN', 'DISMISSED', 'ACTIONED']).default('OPEN'),
});
export type ReportsQuery = z.infer<typeof reportsQuerySchema>;

export const reportActionSchema = z.object({
  /** Rejects the reported spot or deletes the reported review. */
  remove: z.boolean().default(false),
  /** Suspends the reported person; null: no suspension. */
  suspend: z.enum(SUSPENSION_DURATIONS).nullable().default(null),
  /** Shown to the proposer when a spot is removed. */
  reason: z.string().trim().max(500).optional(),
  /** Also takes the reported person's "Verified" badge away. */
  withdrawVerification: z.boolean().optional(),
  /** The suspension's category; the report's reason when left out. */
  category: z.enum(SUSPENSION_CATEGORIES).optional(),
});
export type ReportActionInput = z.infer<typeof reportActionSchema>;

export const takedownsQuerySchema = z.object({
  status: z.enum(['OPEN', 'REMOVED', 'CLOSED']).default('OPEN'),
});
export type TakedownsQuery = z.infer<typeof takedownsQuerySchema>;

export const takedownDecisionSchema = z.object({
  /** True: the spot is removed (it becomes REMOVED, final). False: closed, the spot is restored. */
  remove: z.boolean(),
  response: z.string().trim().max(2000).optional(),
});
export type TakedownDecision = z.infer<typeof takedownDecisionSchema>;

export const suspendUserSchema = z.object({
  duration: z.enum(SUSPENSION_DURATIONS),
  reason: z.string().trim().max(500).optional(),
  /** Also takes the person's "Verified" badge away. */
  withdrawVerification: z.boolean().optional(),
  /** Required: MINOR, NON_CONSENSUAL and ILLEGAL apply in the three 18+ apps. */
  category: z.enum(SUSPENSION_CATEGORIES),
});
export type SuspendUserInput = z.infer<typeof suspendUserSchema>;

export const userIdParamSchema = z.object({ userId: z.uuid() });
export type UserIdParam = z.infer<typeof userIdParamSchema>;

// ---- Photos, videos and verification ---------------------------------------------------

/** The text fields of an upload: `consent` must be "true" (checked by the service, which also
 * deletes the received file whatever happens). */
export const mediaUploadFieldsSchema = z.object({
  consent: z.string().max(10).optional(),
  /** The private album instead of the profile. */
  album: z.enum(MEDIA_ALBUMS).default('PUBLIC'),
  /** One's own item that still carries the old mark and is replaced by this upload. */
  replaces: z.uuid().optional(),
});
export type MediaUploadFields = z.infer<typeof mediaUploadFieldsSchema>;

export const mediaPatchSchema = z
  .object({
    cover: z.literal(true).optional(),
    /** The item's new index in my list (0 = first). */
    position: z.number().int().min(0).max(MEDIA_POSITION_MAX).optional(),
    /** Moves the item into the other album. */
    album: z.enum(MEDIA_ALBUMS).optional(),
  })
  .refine(
    (value) =>
      value.cover !== undefined || value.position !== undefined || value.album !== undefined,
    { message: 'Nothing to change' },
  );
export type MediaPatch = z.infer<typeof mediaPatchSchema>;

export const adminMediaQuerySchema = z.object({
  queue: z.enum(['new', 'hidden', 'all']).default('new'),
});
export type AdminMediaQuery = z.infer<typeof adminMediaQuerySchema>;

export const removeMediaSchema = z.object({
  /** Told to the owner. */
  reason: z.string().trim().min(3).max(500),
  /** Blocks the image (the photo, or the video's poster) so it can't be uploaded again. */
  blockHash: z.boolean().default(true),
  suspend: z.enum(SUSPENSION_DURATIONS).nullable().default(null),
  /** The suspension's category; OTHER when left out. */
  category: z.enum(SUSPENSION_CATEGORIES).default('OTHER'),
  withdrawVerification: z.boolean().default(false),
});
export type RemoveMediaInput = z.infer<typeof removeMediaSchema>;

export const verificationDecisionSchema = z.object({
  outcome: z.enum(['APPROVE', 'REJECT']),
  /** Told to the member (the reason of a rejection). */
  note: z.string().trim().max(500).optional(),
});
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;

// ---- City chat rooms -----------------------------------------------------

export const roomMessageSchema = z.object({
  text: z.string().trim().min(1).max(ROOM_MESSAGE_MAX),
});
export type RoomMessageInput = z.infer<typeof roomMessageSchema>;

export const roomMuteSchema = z.object({ duration: z.enum(SUSPENSION_DURATIONS) });
export type RoomMuteInput = z.infer<typeof roomMuteSchema>;
