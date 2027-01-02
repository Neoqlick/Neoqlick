import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import type { AdultSafetyService } from '../adult/adult-safety.service.js';
import type { SwipeFlashRepository } from './swipe-flash.repository.js';
import { liveVisibility } from './swipe-live.rules.js';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveService } from './swipe-live.service.js';
import type { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import type { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import type { SwipeNoticesService } from './swipe-notices.service.js';
import type { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const VIEWER = 'viewer';

const hostLive = (audience: 'DECK' | 'MATCHES') => ({ hostId: 'host', audience });

describe('liveVisibility: the one rule of who may see a Live', () => {
  const facts = { hostAllowed: true, blocked: false, matched: false };

  it('shows a DECK Live to anyone, and says whether the viewer is a match', () => {
    expect(liveVisibility(VIEWER, hostLive('DECK'), facts)).toEqual({
      visible: true,
      fromMatch: false,
    });
    expect(liveVisibility(VIEWER, hostLive('DECK'), { ...facts, matched: true })).toEqual({
      visible: true,
      fromMatch: true,
    });
  });

  it('shows a MATCHES Live only to a match', () => {
    expect(liveVisibility(VIEWER, hostLive('MATCHES'), facts).visible).toBe(false);
    expect(liveVisibility(VIEWER, hostLive('MATCHES'), { ...facts, matched: true }).visible).toBe(
      true,
    );
  });

  it('shows nothing of a host out of standing or with a block, matched or not', () => {
    for (const audience of ['DECK', 'MATCHES'] as const) {
      expect(
        liveVisibility(VIEWER, hostLive(audience), {
          hostAllowed: false,
          blocked: false,
          matched: true,
        }).visible,
      ).toBe(false);
      expect(
        liveVisibility(VIEWER, hostLive(audience), {
          hostAllowed: true,
          blocked: true,
          matched: true,
        }).visible,
      ).toBe(false);
    }
  });

  it("shows the host their own Live whatever the facts say, and never as a match's", () => {
    expect(
      liveVisibility('host', hostLive('MATCHES'), {
        hostAllowed: false,
        blocked: true,
        matched: false,
      }),
    ).toEqual({ visible: true, fromMatch: false });
  });
});

/** The world of the reads: who is on air, in standing, blocked or matched with the viewer. */
interface World {
  streams: { id: string; hostId: string; audience: 'DECK' | 'MATCHES' }[];
  outOfStanding: Set<string>;
  blocked: Set<string>;
  matched: Set<string>;
}

function setup(world: World) {
  const row = (hostId: string) => world.streams.find((stream) => stream.hostId === hostId);
  const repository = {
    findProfile: vi.fn(async () => ({
      userId: VIEWER,
      termsVersion: SWIPE_TERMS_VERSION,
      suspendedAt: null,
      suspendedUntil: null,
    })),
    findActiveById: vi.fn(async (id: string) => {
      const stream = world.streams.find((s) => s.id === id);
      return stream
        ? {
            ...stream,
            title: 't',
            viewerCount: 0,
            startedAt: NOW,
            sfuRoom: stream.id,
            host: { swipeProfile: { nickname: 'n' }, adultVerification: null, swipePhotos: [] },
          }
        : null;
    }),
    hostAllowed: vi.fn(async (hostId: string) => !world.outOfStanding.has(hostId)),
    isBlockedBetween: vi.fn(async (_viewer: string, hostId: string) => world.blocked.has(hostId)),
    isMatchBetween: vi.fn(async (_viewer: string, hostId: string) => world.matched.has(hostId)),
    activeOfHosts: vi.fn(async (ids: string[]) =>
      ids.flatMap((id) => (row(id) ? [{ ...row(id)! }] : [])),
    ),
    allowedHosts: vi.fn(
      async (ids: string[]) => new Set(ids.filter((id) => !world.outOfStanding.has(id))),
    ),
    blockedAmong: vi.fn(
      async (_viewer: string, ids: string[]) => new Set(ids.filter((id) => world.blocked.has(id))),
    ),
    matchedAmong: vi.fn(
      async (_viewer: string, ids: string[]) => new Set(ids.filter((id) => world.matched.has(id))),
    ),
  };
  const service = new SwipeLiveService(
    repository as unknown as SwipeLiveRepository,
    {} as SwipeFlashRepository,
    { isTest: true, liveRelayViewerBudget: 80 } as unknown as AppConfigService,
    { record: vi.fn() } as unknown as SwipeSocialMetricsService,
    { recordNotice: vi.fn() } as unknown as SwipeNoticesService,
    { record: vi.fn() } as unknown as ActivityService,
    {} as AdultSafetyService,
    new AdultEvents(),
    { registerEnder: vi.fn() } as unknown as SwipeLiveSfuService,
    {
      onBlock: vi.fn(async () => undefined),
      onStanding: vi.fn(async () => undefined),
      onKick: vi.fn(async () => undefined),
      forget: vi.fn(),
      blockedWithGuest: vi.fn(async () => false),
      beforeTicket: vi.fn(async () => null),
    } as unknown as SwipeLiveGuestService,
    {
      onChange: vi.fn(),
      plan: vi.fn(async () => false),
      canRecord: vi.fn(async () => false),
      flags: vi.fn(async () => null),
      syncRecording: vi.fn(),
    } as unknown as SwipeLiveRecordingService,
  );
  return { service, repository };
}

const user = { id: VIEWER } as never;

describe('SwipeLiveService.liveIdsFor: the ring on avatars', () => {
  // Every host of the table has one of the situations the list and the card decide on.
  const hosts = {
    deck: { id: 'live-deck', hostId: 'deck', audience: 'DECK' as const },
    matchesOpen: { id: 'live-m1', hostId: 'matches-match', audience: 'MATCHES' as const },
    matchesClosed: { id: 'live-m2', hostId: 'matches-stranger', audience: 'MATCHES' as const },
    deckMatch: { id: 'live-dm', hostId: 'deck-match', audience: 'DECK' as const },
    blocked: { id: 'live-b', hostId: 'blocked', audience: 'DECK' as const },
    blockedMatch: { id: 'live-bm', hostId: 'blocked-match', audience: 'MATCHES' as const },
    out: { id: 'live-o', hostId: 'out', audience: 'DECK' as const },
    mine: { id: 'live-me', hostId: VIEWER, audience: 'MATCHES' as const },
  };
  const world: World = {
    streams: Object.values(hosts),
    outOfStanding: new Set(['out']),
    blocked: new Set(['blocked', 'blocked-match']),
    matched: new Set(['matches-match', 'deck-match', 'blocked-match']),
  };
  const everyone = [...Object.values(hosts).map((h) => h.hostId), 'nobody-live'];

  it('agrees with the card (one rule) for every kind of host: the ring is there exactly when the card is', async () => {
    const t = setup(world);
    const rings = await t.service.liveIdsFor(VIEWER, everyone, NOW);
    for (const hostId of everyone) {
      const stream = world.streams.find((s) => s.hostId === hostId);
      let card: string | null = null;
      if (stream) {
        card = await t.service.getOne(user, stream.id, NOW).then(
          (found) => found.id,
          () => null,
        );
      }
      expect({ hostId, ring: rings.get(hostId) ?? null }).toEqual({ hostId, ring: card });
    }
    expect(Object.fromEntries(rings)).toEqual({
      deck: 'live-deck',
      'matches-match': 'live-m1',
      'deck-match': 'live-dm',
      [VIEWER]: 'live-me',
    });
  });

  it('reads once for all the people of an answer, however many they are', async () => {
    const t = setup(world);
    const many = Array.from({ length: 300 }, (_, index) => `person-${index}`);
    await t.service.liveIdsFor(VIEWER, [...many, ...everyone, ...everyone], NOW);
    for (const read of [
      t.repository.activeOfHosts,
      t.repository.allowedHosts,
      t.repository.blockedAmong,
      t.repository.matchedAmong,
    ]) {
      expect(read).toHaveBeenCalledTimes(1);
    }
    // A person is asked for once even when the page names them twice, and no read is per person.
    expect(t.repository.activeOfHosts.mock.calls[0]![0]).toHaveLength(
      many.length + everyone.length,
    );
    expect(t.repository.hostAllowed).not.toHaveBeenCalled();
    expect(t.repository.isBlockedBetween).not.toHaveBeenCalled();
    expect(t.repository.isMatchBetween).not.toHaveBeenCalled();
  });

  it('reads nothing for no people, and stops after one read when nobody is live', async () => {
    const t = setup({ ...world, streams: [] });
    expect((await t.service.liveIdsFor(VIEWER, [], NOW)).size).toBe(0);
    expect(t.repository.activeOfHosts).not.toHaveBeenCalled();
    expect((await t.service.liveIdsFor(VIEWER, ['a', 'b'], NOW)).size).toBe(0);
    expect(t.repository.activeOfHosts).toHaveBeenCalledTimes(1);
    expect(t.repository.allowedHosts).not.toHaveBeenCalled();
    expect(t.repository.blockedAmong).not.toHaveBeenCalled();
    expect(t.repository.matchedAmong).not.toHaveBeenCalled();
  });

  it('for one person says the same with the same reads, live or not, there or not', async () => {
    for (const hostId of everyone) {
      const t = setup(world);
      const rings = await t.service.liveIdsFor(VIEWER, [hostId], NOW);
      const alone = setup(world);
      expect(await alone.service.liveIdOf(VIEWER, hostId, NOW)).toBe(rings.get(hostId) ?? null);
      for (const read of [
        alone.repository.activeOfHosts,
        alone.repository.allowedHosts,
        alone.repository.blockedAmong,
        alone.repository.matchedAmong,
      ]) {
        expect({ hostId, reads: read.mock.calls.length }).toEqual({ hostId, reads: 1 });
      }
    }
  });

  it('is as fresh as its read: a block made after it takes the ring from the next answer', async () => {
    const live: World = { ...world, blocked: new Set() };
    const t = setup(live);
    expect((await t.service.liveIdsFor(VIEWER, ['deck'], NOW)).get('deck')).toBe('live-deck');
    live.blocked.add('deck');
    expect((await t.service.liveIdsFor(VIEWER, ['deck'], NOW)).has('deck')).toBe(false);
    live.streams = [];
    live.blocked.clear();
    expect((await t.service.liveIdsFor(VIEWER, ['deck'], NOW)).has('deck')).toBe(false);
  });
});

describe('the Live card says it can be shared', () => {
  it('has share: true in the answer of one Live and in the list', async () => {
    const world: World = {
      streams: [{ id: 'live-deck', hostId: 'deck', audience: 'DECK' }],
      outOfStanding: new Set(),
      blocked: new Set(),
      matched: new Set(),
    };
    const t = setup(world);
    expect(await t.service.getOne(user, 'live-deck', NOW)).toMatchObject({ share: true });
    (t.repository as Record<string, unknown>).listActiveForViewer = vi.fn(async () => ({
      streams: [await t.repository.findActiveById('live-deck')],
      matchHostIds: new Set<string>(),
    })) as never;
    const { items } = await t.service.list(user, NOW);
    expect(items).toHaveLength(1);
    expect(items.every((card) => card.share === true)).toBe(true);
  });
});
