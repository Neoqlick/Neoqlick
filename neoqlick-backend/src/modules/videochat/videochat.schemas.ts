import { z } from 'zod';
import { countrySchema } from '../../common/countries.js';
import { SUSPENSION_CATEGORIES } from '../adult/adult.rules.js';

/** Version of the rules and terms people accept (see `common/terms-versions`). */
export { VIDEOCHAT_TERMS_VERSION } from '../../common/terms-versions.js';

/** Explicit content between adults is allowed, so nudity is not a reason (see schema.prisma). */
export const REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'HATE',
  'SPAM',
  'OTHER',
] as const;
export const reportReasonSchema = z.enum(REPORT_REASONS);
export type ReportReason = z.infer<typeof reportReasonSchema>;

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

export const reportsQuerySchema = z.object({
  status: z.enum(['OPEN', 'DISMISSED', 'ACTIONED']).default('OPEN'),
});
export type ReportsQuery = z.infer<typeof reportsQuerySchema>;

/** `?days=7|30|90` of the statistics history (default 30). */
export const historyQuerySchema = z.object({
  days: z
    .enum(['7', '30', '90'])
    .default('30')
    .transform((days) => Number(days) as 7 | 30 | 90),
});
export type HistoryQuery = z.infer<typeof historyQuerySchema>;

export const GENDERS = ['WOMAN', 'MAN', 'NONBINARY'] as const;

/** Interests a profile can show (a fixed list: nothing to moderate). */
export const INTERESTS = [
  'chat',
  'friends',
  'flirting',
  'music',
  'movies',
  'series',
  'gaming',
  'sports',
  'fitness',
  'travel',
  'books',
  'art',
  'photography',
  'tech',
  'food',
  'anime',
  'languages',
  'nature',
  'pets',
  'fashion',
  // Adult (+18) interests: the video chat allows explicit content between consenting adults.
  'spicy',
  'explicit',
  'showing',
  'watching',
  'roleplay',
  'fetish',
  'bdsm',
  'striptease',
  'mutual',
  'couples',
  'lgbtq',
  'nostrings',
] as const;
export type Interest = (typeof INTERESTS)[number];
export const MAX_INTERESTS = 5;
export const genderSchema = z.enum(GENDERS);

/** Public profile and matching filters. All free. */
export const settingsSchema = z.object({
  /** Show the account's username to partners (a string) or no name (null); omitted: unchanged. */
  nickname: z.string().trim().min(1).max(40).nullable().optional(),
  /** Saved on the account and every app profile; omitted: unchanged, null: cleared. */
  gender: genderSchema.nullable().optional(),
  seeking: z
    .array(genderSchema)
    .max(3)
    .transform((list) => [...new Set(list)]),
  country: countrySchema.nullable().optional(),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .nullable(),
  sameCountryOnly: z.boolean(),
  sameLanguageOnly: z.boolean(),
  interests: z
    .array(z.enum(INTERESTS))
    .transform((list) => [...new Set(list)])
    .pipe(z.array(z.enum(INTERESTS)).max(MAX_INTERESTS))
    .default([]),
});
export type VideochatSettings = z.infer<typeof settingsSchema>;

/**
 * `PATCH /videochat/profile`: one section, additive. Every field is optional and has no
 * default: absent is unchanged, `null` only clears the language. Gender, country, username and age
 * are the account's, so they are not here: an unknown field is a 400.
 */
export const settingsPatchSchema = z.strictObject({
  seeking: z
    .array(genderSchema)
    .max(3)
    .transform((list) => [...new Set(list)])
    .optional(),
  interests: z
    .array(z.enum(INTERESTS))
    .transform((list) => [...new Set(list)])
    .pipe(z.array(z.enum(INTERESTS)).max(MAX_INTERESTS))
    .optional(),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .nullable()
    .optional(),
  sameCountryOnly: z.boolean().optional(),
  sameLanguageOnly: z.boolean().optional(),
  /** True shows the account's username to partners, false hides it. */
  showName: z.boolean().optional(),
  peakAlerts: z.boolean().optional(),
});
export type VideochatSettingsPatch = z.infer<typeof settingsPatchSchema>;
/** The settings as saved: nickname, gender and country are always there (null: none). */
export type VideochatSettingsView = Omit<VideochatSettings, 'nickname' | 'gender' | 'country'> & {
  nickname: string | null;
  gender: (typeof GENDERS)[number] | null;
  country: string | null;
};

/**
 * What a partner sees of someone in a call: their profile and the country they connect from
 * (from their address, in memory only, null when unknown).
 */
export type PartnerProfile = PublicProfile & { connectedCountry: string | null };

/** What a partner sees of someone during a call. */
export interface PublicProfile {
  nickname: string | null;
  gender: (typeof GENDERS)[number] | null;
  country: string | null;
  language: string | null;
  interests: Interest[];
  /** Their verification photo was approved by the team: the "verified" badge. */
  verified: boolean;
}

export const SUSPENSION_DURATIONS = ['24h', '7d', '30d', 'permanent'] as const;
export type SuspensionDuration = (typeof SUSPENSION_DURATIONS)[number];
const HOUR_MS = 60 * 60 * 1000;
const DURATION_MS: Record<SuspensionDuration, number | null> = {
  '24h': 24 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
  '30d': 30 * 24 * HOUR_MS,
  permanent: null,
};

/** When a suspension of `duration` starting at `now` ends; null: until lifted. */
export function suspensionEnd(duration: SuspensionDuration, now: Date): Date | null {
  const ms = DURATION_MS[duration];
  return ms === null ? null : new Date(now.getTime() + ms);
}

export const suspendSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  duration: z.enum(SUSPENSION_DURATIONS).default('permanent'),
  /** The suspension's category; the report's reason when left out. */
  category: z.enum(SUSPENSION_CATEGORIES).optional(),
});
export type SuspendInput = z.infer<typeof suspendSchema>;

/** Several reports dismissed or suspended at once from the moderation page. */
export const bulkReportsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  action: z.enum(['dismiss', 'suspend']),
  duration: z.enum(SUSPENSION_DURATIONS).default('permanent'),
  /** The suspensions' category; the most serious report reason of each person when left out. */
  category: z.enum(SUSPENSION_CATEGORIES).optional(),
});
export type BulkReportsInput = z.infer<typeof bulkReportsSchema>;

export const suspendUserSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  duration: z.enum(SUSPENSION_DURATIONS),
  /** Required: MINOR, NON_CONSENSUAL and ILLEGAL apply in the three 18+ apps. */
  category: z.enum(SUSPENSION_CATEGORIES),
});
export type SuspendUserInput = z.infer<typeof suspendUserSchema>;

export const appealSchema = z.object({
  message: z.string().trim().min(10).max(2_000),
});
export type AppealInput = z.infer<typeof appealSchema>;

/** A browser's Web Push subscription (PushSubscription.toJSON()) and the notification language. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2_000),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
  locale: z.enum(['en', 'es']).default('en'),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const peakAlertsSchema = z.object({ on: z.boolean() });
export type PeakAlertsInput = z.infer<typeof peakAlertsSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().min(1).max(2_000),
});
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;

export const appealsQuerySchema = z.object({
  status: z.enum(['OPEN', 'ACCEPTED', 'REJECTED']).default('OPEN'),
});
export type AppealsQuery = z.infer<typeof appealsQuerySchema>;

export const appealDecisionSchema = z.object({
  response: z.string().trim().min(1).max(2_000).optional(),
});
export type AppealDecisionInput = z.infer<typeof appealDecisionSchema>;

export const userIdParamSchema = z.object({ userId: z.uuid() });
export type UserIdParam = z.infer<typeof userIdParamSchema>;

// --- WebSocket messages (browser → server) ----------------------------------------------------

const sdpSchema = z.object({
  type: z.enum(['offer', 'answer']),
  sdp: z.string().min(1).max(20_000),
});

const candidateSchema = z.object({
  candidate: z.string().max(2_000),
  sdpMid: z.string().max(64).nullable().optional(),
  sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
});

/** WebRTC negotiation, relayed as is to the partner. */
export const signalDataSchema = z.union([
  z.object({ sdp: sdpSchema }).strict(),
  z.object({ candidate: candidateSchema }).strict(),
]);
export type SignalData = z.infer<typeof signalDataSchema>;

export const CHAT_MAX_LENGTH = 500;

/** People in a group call at once (browser-to-browser mesh: each one sends to all the others). */
export const GROUP_MAX = 4;

/** Quick reactions a person can send during a call (a fixed set: nothing to moderate). */
export const REACTIONS = ['❤️', '😂', '😮', '🔥', '👍', '😘'] as const;

export const clientMessageSchema = z.discriminatedUnion('type', [
  /** `media: 'sfu'`: this page speaks the SFU path (rooms and tokens); absent: the relay path. */
  z.object({
    type: z.literal('auth'),
    ticket: z.string().min(16).max(128),
    media: z.literal('sfu').optional(),
  }),
  z.object({ type: z.literal('join'), media: z.literal('sfu').optional() }),
  /** A new SFU token for the call or group this socket is in (LiveKit needs a full rejoin). */
  z.object({ type: z.literal('media-token') }),
  /** `ref`: the call it is about; a `next` for a call that already ended is ignored. */
  z.object({ type: z.literal('next'), ref: z.uuid().optional() }),
  z.object({ type: z.literal('leave') }),
  /** Search without my own filters, for this wait only. */
  z.object({ type: z.literal('widen') }),
  z.object({ type: z.literal('signal'), data: signalDataSchema }),
  z.object({ type: z.literal('chat'), text: z.string().trim().min(1).max(CHAT_MAX_LENGTH) }),
  z.object({ type: z.literal('typing'), on: z.boolean() }),
  z.object({ type: z.literal('react'), emoji: z.enum(REACTIONS) }),
  z.object({
    type: z.literal('report'),
    ref: z.uuid().optional(),
    reason: reportReasonSchema,
    details: z.string().trim().max(1_000).optional(),
  }),
  z.object({ type: z.literal('block'), ref: z.uuid().optional() }),
  /** "I like them": the current partner or the one of a call that just ended. */
  z.object({ type: z.literal('like'), ref: z.uuid().optional() }),
  /** Call a mutual contact who is in the video chat and free. */
  z.object({ type: z.literal('call'), contactId: z.uuid() }),
  z.object({ type: z.literal('answer'), callId: z.uuid(), accept: z.boolean() }),
  // --- Group calls (mutual contacts, up to GROUP_MAX people) ---
  /** Invite a contact to my group (one is created when I'm in none). */
  z.object({ type: z.literal('group-invite'), contactId: z.uuid() }),
  z.object({ type: z.literal('group-answer'), groupId: z.uuid(), accept: z.boolean() }),
  z.object({ type: z.literal('group-leave') }),
  /** WebRTC negotiation with one member of my group. */
  z.object({ type: z.literal('group-signal'), to: z.uuid(), data: signalDataSchema }),
  z.object({ type: z.literal('group-chat'), text: z.string().trim().min(1).max(CHAT_MAX_LENGTH) }),
  z
    .object({
      type: z.literal('group-report'),
      memberId: z.uuid(),
      ref: z.uuid().optional(),
      reason: reportReasonSchema,
      details: z.string().trim().max(1_000).optional(),
    })
    .refine((message) => message.ref === undefined || message.ref === message.memberId),
  /** `ref`: for a member it is their member id; its presence marks a page that tracks the answer. */
  z
    .object({ type: z.literal('group-block'), memberId: z.uuid(), ref: z.uuid().optional() })
    .refine((message) => message.ref === undefined || message.ref === message.memberId),
  /** My contacts and whether each can be invited now. */
  z.object({ type: z.literal('group-contacts') }),
  /** After a lost socket, on the new one right after `ready`: take my call or group back. */
  z.object({ type: z.literal('resume'), token: z.string().min(32).max(1_024) }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** Server → browser. */
export type ServerMessage =
  /** `refs`: this server names calls by reference (an answer without one is not about a press). */
  | { type: 'ready'; refs?: boolean }
  /**
   * `others`: people waiting who can't be paired with this one now (filters, blocks, cooldown);
   * `filtered`: this person has filters; `widened`: this wait ignores them.
   */
  | { type: 'waiting'; others: number; filtered: boolean; widened: boolean }
  /** `ref`: this call's opaque reference for this connection (it names no account). */
  | {
      type: 'matched';
      initiator: boolean;
      partner: PartnerProfile;
      ref: string;
      resume?: string;
      /** The SFU room's address and this person's token: only in the SFU pool. */
      media?: MediaAccess;
    }
  | { type: 'signal'; data: SignalData }
  | { type: 'chat'; text: string }
  | { type: 'typing'; on: boolean }
  | { type: 'react'; emoji: (typeof REACTIONS)[number] }
  | { type: 'partner-left' }
  /** `ref`: with a block or report by reference, the call it was about. */
  | { type: 'reported'; ref?: string }
  | { type: 'blocked'; ref?: string }
  | { type: 'suspended' }
  | { type: 'liked'; ref?: string }
  /** We liked each other: contacts now. */
  | { type: 'mutual'; nickname: string | null }
  /** Ringing a contact; `incoming` is what they get. */
  | { type: 'calling'; callId: string; partner: PartnerProfile }
  | { type: 'incoming'; callId: string; partner: PartnerProfile }
  | { type: 'call-ended'; callId: string; reason: CallEndReason }
  /** People connected to the video chat now. */
  | { type: 'online'; count: number }
  /** I'm in a group: my member id and the others (I make an offer to each one). */
  | {
      type: 'group';
      groupId: string;
      self: string;
      members: GroupMember[];
      resume?: string;
      media?: MediaAccess;
    }
  /** Who is in the group, by SFU identity, so that tiles are mapped to members. */
  /**
   * After a resume: who is in the group now, as `group` lists them (the others, with their profile);
   * followed by a `group-state` with the identities.
   */
  | { type: 'group-roster'; groupId: string; self: string; members: GroupMember[] }
  | { type: 'group-state'; members: Array<{ member: string; identity: string }> }
  /** The group's media was lost with an API restart: it is over. */
  | { type: 'group-ended' }
  | { type: 'media-token'; media: MediaAccess }
  | { type: 'group-joined'; member: GroupMember }
  | { type: 'group-left'; memberId: string }
  /** A contact invites me to their group of `size` people. */
  | { type: 'group-invited'; groupId: string; from: PartnerProfile; size: number }
  | {
      type: 'group-invite-ended';
      groupId: string;
      /** Who was invited (to the inviter), or who invited (to the invited). */
      nickname: string | null;
      reason: GroupInviteEndReason;
    }
  | { type: 'group-signal'; from: string; data: SignalData }
  | { type: 'group-chat'; from: string; text: string }
  | { type: 'group-contacts'; items: GroupContact[] }
  /** New TURN credentials (every 4 hours and right after a resume); new connections use them. */
  | {
      type: 'ice';
      iceServers: Array<{ urls: string[]; username?: string; credential?: string }>;
      iceTransportPolicy: 'relay' | 'all';
      expiresAt: number;
      /** The server's clock: the client measures the time left against it, not against its own. */
      now: number;
    }
  /** A new resume token (every 5 minutes while the call or group lasts). */
  | { type: 'resume-token'; token: string }
  /** The call or group is taken back: `ref` is the call's reference (1:1), `resume` a new token. */
  | { type: 'resumed'; ref?: string; resume: string; partnerAway?: boolean }
  /** Nothing to take back (too late, or not this account's): as if the partner had left. */
  | { type: 'resume-gone' }
  /** The partner's socket closed; their call is kept for 30 seconds. */
  | { type: 'partner-reconnecting' }
  | { type: 'partner-back' }
  /** The same for a member of my group (the id stays the same when they come back). */
  | { type: 'group-reconnecting'; memberId: string }
  | { type: 'group-back'; memberId: string }
  /** `ref`: with a failed block or report, who a retry reaches. */
  | { type: 'error'; code: VideochatErrorCode; ref?: string };

/** What a page needs to join an SFU room. */
export interface MediaAccess {
  url: string;
  token: string;
}

/** Someone in a group, as the others see them (the id is per connection, not the account's). */
export interface GroupMember {
  memberId: string;
  profile: PartnerProfile;
}

/** A contact and whether they can be invited to a group now. */
export interface GroupContact {
  contactId: string;
  nickname: string | null;
  status: 'free' | 'busy' | 'offline' | 'in-group' | 'invited';
}

/** Why an invitation to a group did not end in someone joining. */
export type GroupInviteEndReason =
  'declined' | 'timeout' | 'busy' | 'offline' | 'full' | 'gone' | 'blocked' | 'not-contact';

/** Why a call to a contact did not start. */
export type CallEndReason = 'declined' | 'timeout' | 'busy' | 'offline' | 'cancelled';

export type VideochatErrorCode =
  | 'bad-message'
  | 'not-authenticated'
  | 'invalid-ticket'
  | 'rate-limited'
  | 'no-partner'
  | 'replaced'
  | 'not-contact'
  | 'not-in-group'
  /** The block could not be saved (the two stay apart for now); try again. */
  | 'block-failed'
  /** The report could not be completed (it may already be stored); try again. */
  | 'report-failed'
  /** The report is saved but the block is not: press Block to try again. */
  | 'report-block-failed'
  /** The call a block, report or like named is no longer available. */
  | 'target-gone'
  /** The SFU or its budget cannot serve the request now (shown as the service being busy). */
  | 'media-unavailable'
  /** A `media-token` that the pairing, the standing, a block or a revocation does not allow. */
  | 'media-denied'
  /** The other end is on the older path: reload the page. */
  | 'upgrade-required';

export const verificationDecisionSchema = z.object({
  outcome: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(300).optional(),
});
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;
