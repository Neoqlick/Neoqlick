import { describe, expect, it } from 'vitest';
import { AdultApp } from '../../generated/prisma/enums.js';
import { CATALOGUE, effectiveChoice, kindSpec, kindsOf } from './notification-catalogue.js';

const ID = '3f0c2a52-7b5e-4b1e-9d7b-0a2f6d6a7c11';

describe('the notification catalogue', () => {
  it('has the kinds of the three apps and no kind twice in an app', () => {
    const keys = CATALOGUE.map((entry) => `${entry.app}:${entry.kind}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(kindsOf('CRUISING').map((entry) => entry.kind)).toEqual([
      'MESSAGE',
      'WINK',
      'FAVORITE_ACTIVITY',
      'MEETUP_PLANNED',
      'MEETUP_CANCELLED',
      'ALBUM_SHARED',
      'INCOMING_CALL',
      'MISSED_CALL',
      'SAFETY_ALERT',
      'VISITS',
      'SPOT_PUBLISHED',
      'SPOT_REJECTED',
      'SPOT_REMOVED',
      'MEDIA_REMOVED',
      'VERIFICATION_DECIDED',
    ]);
    expect(kindsOf('SWIPE').map((entry) => entry.kind)).toEqual([
      'MESSAGE',
      'MATCH',
      'LOVED',
      'LIVE_STARTED',
      'LIVE_REMINDER',
      'INCOMING_CALL',
      'MISSED_CALL',
    ]);
    expect(kindsOf('VIDEOCHAT').map((entry) => entry.kind)).toEqual([
      'WAITING',
      'PEAK_TIME',
      'INCOMING_CALL',
      'GROUP_INVITE',
    ]);
    for (const app of Object.values(AdultApp)) expect(kindsOf(app).length).toBeGreaterThan(0);
  });

  it('keeps a kind inside its own app', () => {
    expect(kindSpec('SWIPE', 'WINK')).toBeUndefined();
    expect(kindSpec('CRUISING', 'MATCH')).toBeUndefined();
    expect(kindSpec('VIDEOCHAT', 'MESSAGE')).toBeUndefined();
    expect(kindSpec('SWIPE', 'MESSAGE')?.app).toBe('SWIPE');
  });

  it('marks the daily limit, urgency, defaults and mandatory kinds as the table says', () => {
    const limited = CATALOGUE.filter((entry) => entry.limited).map((e) => `${e.app}:${e.kind}`);
    expect(limited.toSorted()).toEqual(
      [
        'CRUISING:WINK',
        'CRUISING:FAVORITE_ACTIVITY',
        'CRUISING:MEETUP_PLANNED',
        'CRUISING:MEETUP_CANCELLED',
        'CRUISING:ALBUM_SHARED',
        'SWIPE:MATCH',
        'SWIPE:LOVED',
        'SWIPE:LIVE_STARTED',
        'VIDEOCHAT:WAITING',
        'VIDEOCHAT:PEAK_TIME',
      ].toSorted(),
    );
    expect(CATALOGUE.filter((entry) => entry.urgent).map((e) => `${e.app}:${e.kind}`)).toEqual([
      'CRUISING:INCOMING_CALL',
      'CRUISING:SAFETY_ALERT',
      'SWIPE:INCOMING_CALL',
      'VIDEOCHAT:INCOMING_CALL',
      'VIDEOCHAT:GROUP_INVITE',
    ]);
    // Messages are never held by the limit; urgent and mandatory kinds are never limited.
    const never = CATALOGUE.filter((e) => e.kind === 'MESSAGE' || e.urgent || e.mandatory);
    expect(never.length).toBeGreaterThan(0);
    expect(never.filter((entry) => entry.limited)).toEqual([]);
    expect(
      CATALOGUE.filter((entry) => !entry.pushDefault).map((e) => `${e.app}:${e.kind}`),
    ).toEqual(['CRUISING:VISITS', 'VIDEOCHAT:WAITING', 'VIDEOCHAT:PEAK_TIME']);
    expect(CATALOGUE.filter((entry) => entry.mandatory).map((e) => e.kind)).toEqual([
      'SPOT_PUBLISHED',
      'SPOT_REJECTED',
      'SPOT_REMOVED',
      'MEDIA_REMOVED',
      'VERIFICATION_DECIDED',
    ]);
  });

  it('names an actor only where one person causes the event', () => {
    expect(
      CATALOGUE.filter((entry) => entry.actor !== false).map(
        (entry) => `${entry.app}:${entry.kind}`,
      ),
    ).toEqual([
      'CRUISING:MESSAGE',
      'CRUISING:MEETUP_CANCELLED',
      'CRUISING:ALBUM_SHARED',
      'CRUISING:INCOMING_CALL',
      'CRUISING:MISSED_CALL',
      'SWIPE:MESSAGE',
      'SWIPE:MATCH',
      'SWIPE:LOVED',
      'SWIPE:LIVE_STARTED',
      'SWIPE:LIVE_REMINDER',
      'SWIPE:INCOMING_CALL',
      'SWIPE:MISSED_CALL',
      'VIDEOCHAT:INCOMING_CALL',
      'VIDEOCHAT:GROUP_INVITE',
    ]);
    // Only a meetup cancelled by the team may lack one; every other named kind needs it.
    expect(
      CATALOGUE.filter((entry) => entry.actor === 'optional').map((entry) => entry.kind),
    ).toEqual(['MEETUP_CANCELLED']);
    // Counted and anonymous kinds have no actor.
    for (const kind of ['WINK', 'VISITS', 'FAVORITE_ACTIVITY']) {
      expect(kindSpec('CRUISING', kind)?.actor).toBe(false);
    }
  });

  it('accepts ids, counts and flags and refuses a text or an unknown field', () => {
    const message = kindSpec('CRUISING', 'MESSAGE')!;
    expect(message.data.safeParse({ conversationId: ID }).success).toBe(true);
    expect(message.data.safeParse({ conversationId: 'hello there' }).success).toBe(false);
    expect(message.data.safeParse({ conversationId: ID, text: 'hi' }).success).toBe(false);
    expect(message.data.safeParse({}).success).toBe(false);
    const wink = kindSpec('CRUISING', 'WINK')!;
    expect(wink.data.safeParse({ count: 3 }).success).toBe(true);
    expect(wink.data.safeParse({ count: 0 }).success).toBe(false);
    expect(wink.data.safeParse({ count: 1, name: 'Ana' }).success).toBe(false);
    expect(kindSpec('CRUISING', 'MEDIA_REMOVED')!.data.safeParse({ note: 'x' }).success).toBe(
      false,
    );
    expect(
      kindSpec('CRUISING', 'VERIFICATION_DECIDED')!.data.safeParse({ status: 'APPROVED' }).success,
    ).toBe(true);
    expect(
      kindSpec('CRUISING', 'VERIFICATION_DECIDED')!.data.safeParse({ status: 'maybe' }).success,
    ).toBe(false);
  });

  it('has the two call kinds in Swipe and Cruising: one urgent, one not, never limited, ids only', () => {
    for (const app of ['SWIPE', 'CRUISING'] as const) {
      const incoming = kindSpec(app, 'INCOMING_CALL')!;
      const missed = kindSpec(app, 'MISSED_CALL')!;
      // The ring is urgent (ignores quiet hours); the missed-call entry is not, so quiet hours hold it.
      expect(incoming).toMatchObject({ urgent: true, limited: false, pushDefault: true });
      expect(missed).toMatchObject({ urgent: false, limited: false, pushDefault: true });
      for (const entry of [incoming, missed]) {
        expect(entry).toMatchObject({ actor: 'required', mandatory: false, pushable: true });
        expect(entry.group({ callId: ID, tieId: ID }, '2026-12-18')).toBeNull();
        expect(entry.data.safeParse({ callId: ID, tieId: ID }).success).toBe(true);
        // Ids only: no name, no text, no token, and both ids are required.
        expect(entry.data.safeParse({ callId: ID, tieId: ID, name: 'Ana' }).success).toBe(false);
        expect(entry.data.safeParse({ callId: ID }).success).toBe(false);
        expect(entry.data.safeParse({ callId: 'x', tieId: ID }).success).toBe(false);
      }
    }
    expect(kindSpec('SWIPE', 'MISSED_CALL')?.app).toBe('SWIPE');
  });

  it('has LIVE_STARTED as the way in to a Live: push on, not urgent, limited by the person, one entry per Live', () => {
    const started = kindSpec('SWIPE', 'LIVE_STARTED')!;
    expect(started).toMatchObject({
      pushDefault: true,
      pushable: true,
      urgent: false,
      mandatory: false,
      counted: false,
      limited: true,
      actor: 'required',
    });
    expect(effectiveChoice(started)).toEqual({ centre: true, push: true });
    // A stored choice keeps its meaning.
    expect(effectiveChoice(started, { centre: true, push: false })).toEqual({
      centre: true,
      push: false,
    });
    expect(started.group({ liveId: ID }, '2026-12-18')).toBe(`live:${ID}`);
    expect(started.data.safeParse({ liveId: ID }).success).toBe(true);
    // Ids only: no title, no name.
    expect(started.data.safeParse({ liveId: ID, title: 'x' }).success).toBe(false);
    expect(started.data.safeParse({ liveId: 'x' }).success).toBe(false);
    expect(started.data.safeParse({}).success).toBe(false);
  });

  it('has LIVE_REMINDER outside the daily limit, one entry per Live, ids only', () => {
    const reminder = kindSpec('SWIPE', 'LIVE_REMINDER')!;
    expect(reminder).toMatchObject({
      pushDefault: true,
      pushable: true,
      urgent: false,
      mandatory: false,
      counted: false,
      limited: false,
      actor: 'required',
    });
    expect(reminder.group({ liveId: ID }, '2026-12-18')).toBe(`live:${ID}`);
    expect(reminder.group({}, '2026-12-18')).toBeNull();
    expect(reminder.data.safeParse({ liveId: ID }).success).toBe(true);
    expect(reminder.data.safeParse({ liveId: ID, title: 'x' }).success).toBe(false);
    expect(reminder.data.safeParse({}).success).toBe(false);
  });

  it('folds under the keys of today', () => {
    expect(kindSpec('CRUISING', 'MESSAGE')!.group({ conversationId: ID }, '2026-12-18')).toBe(
      `message:${ID}`,
    );
    expect(kindSpec('CRUISING', 'FAVORITE_ACTIVITY')!.group({ spotId: ID }, '2026-12-18')).toBe(
      `favorite:${ID}`,
    );
    expect(kindSpec('CRUISING', 'WINK')!.group({}, '2026-12-18')).toBe('wink');
    expect(kindSpec('CRUISING', 'VISITS')!.group({}, '2026-12-18')).toBe('visits:2026-12-18');
    expect(kindSpec('SWIPE', 'MESSAGE')!.group({ matchId: ID }, '2026-12-18')).toBe(
      `message:${ID}`,
    );
    expect(kindSpec('VIDEOCHAT', 'WAITING')!.group({}, '2026-12-18')).toBe('waiting:2026-12-18');
    expect(kindSpec('VIDEOCHAT', 'PEAK_TIME')!.group({}, '2026-12-18')).toBe('peak:2026-12-18');
    expect(kindSpec('SWIPE', 'MATCH')!.group({ matchId: ID }, '2026-12-18')).toBeNull();
    for (const entry of CATALOGUE) {
      expect((entry.group({}, '2026-12-18') ?? '').length).toBeLessThanOrEqual(80);
    }
  });
});
