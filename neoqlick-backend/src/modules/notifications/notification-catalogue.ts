import { z } from 'zod';
import type { AdultApp } from '../../generated/prisma/enums.js';

/**
 * Every kind of notification of the three apps, with the rules that belong to the kind. A kind is
 * checked here, in code: a new one is a change to this list and not a migration.
 */
export interface KindSpec {
  app: AdultApp;
  kind: string;
  /** Whether its push is on until the person changes it. */
  pushDefault: boolean;
  /** False: the kind never pushes, whatever a row says (the day's visits). */
  pushable: boolean;
  /** Counts toward and is held by the person's daily limit (automated rules, events in bursts). */
  limited: boolean;
  /** Someone waits for an answer now, or it is about safety: ignores quiet hours and the limit. */
  urgent: boolean;
  /** The team's decisions: always in the centre, the person may only turn the push off. */
  mandatory: boolean;
  /** An unread one counts what happened: a new event adds to `data.count`. */
  counted: boolean;
  /**
   * Whether the event is caused by one person the recipient may be told about (`actorId`):
   * required, optional (a meetup cancelled by its organiser) or never.
   */
  actor: 'required' | 'optional' | false;
  /** What `data` may hold: ids, counts and flags, never a text, a name or a place. */
  data: z.ZodType<Record<string, string | number | boolean>>;
  /** The key that folds unread rows into one, from the data and the day (null: never folds). */
  group: (data: Record<string, unknown>, day: string) => string | null;
}

const id = z.uuid();
const count = z.number().int().min(1).max(1_000_000);
const none = z.strictObject({});
/** The ids of a call's entry: the call and the match or conversation it is in (no name, no text). */
const callData = z.strictObject({ callId: id, tieId: id });
const noGroup = () => null;

type Overrides = Partial<Omit<KindSpec, 'app' | 'kind'>>;

function spec(app: AdultApp, kind: string, overrides: Overrides = {}): KindSpec {
  return {
    app,
    kind,
    pushDefault: true,
    pushable: true,
    limited: false,
    urgent: false,
    mandatory: false,
    counted: false,
    actor: false,
    data: none,
    group: noGroup,
    ...overrides,
  };
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** A team decision about the person's own content: always in the centre, never held. */
const decision = (kind: string, data: KindSpec['data'] = none) =>
  spec('CRUISING', kind, { mandatory: true, data });

export const CATALOGUE: readonly KindSpec[] = [
  // Cruising
  spec('CRUISING', 'MESSAGE', {
    actor: 'required',
    data: z.strictObject({ conversationId: id }),
    group: (data) => (text(data.conversationId) ? `message:${text(data.conversationId)}` : null),
  }),
  spec('CRUISING', 'WINK', {
    limited: true,
    counted: true,
    data: z.strictObject({ count }),
    group: () => 'wink',
  }),
  spec('CRUISING', 'FAVORITE_ACTIVITY', {
    limited: true,
    data: z.strictObject({ spotId: id }),
    group: (data) => (text(data.spotId) ? `favorite:${text(data.spotId)}` : null),
  }),
  spec('CRUISING', 'MEETUP_PLANNED', { limited: true, data: z.strictObject({ spotId: id }) }),
  spec('CRUISING', 'MEETUP_CANCELLED', {
    limited: true,
    actor: 'optional',
    data: z.strictObject({ meetupId: id }),
  }),
  spec('CRUISING', 'ALBUM_SHARED', {
    limited: true,
    actor: 'required',
    data: z.strictObject({ conversationId: id }),
  }),
  // A person of a conversation rings: deleted when the ring ends. Urgent, never held by the limit.
  spec('CRUISING', 'INCOMING_CALL', { urgent: true, actor: 'required', data: callData }),
  // The ring was cancelled or not answered: not urgent, so quiet hours hold its push.
  spec('CRUISING', 'MISSED_CALL', { actor: 'required', data: callData }),
  spec('CRUISING', 'SAFETY_ALERT', { urgent: true, data: z.strictObject({ spotId: id }) }),
  spec('CRUISING', 'VISITS', {
    pushDefault: false,
    pushable: false,
    counted: true,
    data: z.strictObject({ count }),
    group: (_data, day) => `visits:${day}`,
  }),
  decision('SPOT_PUBLISHED', z.strictObject({ spotId: id })),
  decision('SPOT_REJECTED', z.strictObject({ spotId: id })),
  decision('SPOT_REMOVED', z.strictObject({ spotId: id })),
  decision('MEDIA_REMOVED'),
  decision(
    'VERIFICATION_DECIDED',
    z.strictObject({ status: z.enum(['APPROVED', 'REJECTED', 'WITHDRAWN']) }),
  ),
  // Swipe
  spec('SWIPE', 'MESSAGE', {
    actor: 'required',
    data: z.strictObject({ matchId: id }),
    group: (data) => (text(data.matchId) ? `message:${text(data.matchId)}` : null),
  }),
  spec('SWIPE', 'MATCH', {
    limited: true,
    actor: 'required',
    data: z.strictObject({ matchId: id }),
  }),
  spec('SWIPE', 'LOVED', { limited: true, actor: 'required' }),
  // A person you matched with went live: push on until the person turns it off, not urgent (quiet
  // hours hold it) and counted by the person's own daily limit. One entry per Live.
  spec('SWIPE', 'LIVE_STARTED', {
    limited: true,
    actor: 'required',
    data: z.strictObject({ liveId: id }),
    group: (data) => (text(data.liveId) ? `live:${text(data.liveId)}` : null),
  }),
  // Told only to who pressed "Remind me", instead of LIVE_STARTED: the person asked for it, so the
  // daily limit neither holds nor counts it. One entry per Live.
  spec('SWIPE', 'LIVE_REMINDER', {
    limited: false,
    actor: 'required',
    data: z.strictObject({ liveId: id }),
    group: (data) => (text(data.liveId) ? `live:${text(data.liveId)}` : null),
  }),
  spec('SWIPE', 'INCOMING_CALL', { urgent: true, actor: 'required', data: callData }),
  spec('SWIPE', 'MISSED_CALL', { actor: 'required', data: callData }),
  // Videochat
  spec('VIDEOCHAT', 'WAITING', {
    pushDefault: false,
    limited: true,
    group: (_data, day) => `waiting:${day}`,
  }),
  spec('VIDEOCHAT', 'PEAK_TIME', {
    pushDefault: false,
    limited: true,
    group: (_data, day) => `peak:${day}`,
  }),
  spec('VIDEOCHAT', 'INCOMING_CALL', { urgent: true, actor: 'required' }),
  spec('VIDEOCHAT', 'GROUP_INVITE', { urgent: true, actor: 'required' }),
];

const BY_KEY = new Map(CATALOGUE.map((entry) => [`${entry.app}:${entry.kind}`, entry]));

/** The rules of a kind of an app; undefined when the app has no such kind. */
export function kindSpec(app: AdultApp, kind: string): KindSpec | undefined {
  return BY_KEY.get(`${app}:${kind}`);
}

/** The kinds of one app, in the catalogue's order. */
export function kindsOf(app: AdultApp): KindSpec[] {
  return CATALOGUE.filter((entry) => entry.app === app);
}

/** What a person's stored row (if any) makes of a kind's two switches: the rest is the default. */
export function effectiveChoice(
  entry: KindSpec,
  row?: { centre: boolean; push: boolean } | null,
): { centre: boolean; push: boolean } {
  return {
    centre: entry.mandatory ? true : (row?.centre ?? true),
    push: entry.pushable && (row?.push ?? entry.pushDefault),
  };
}
