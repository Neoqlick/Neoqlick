import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import type { AdultSafetyService } from '../adult/adult-safety.service.js';
import type { SwipeFlashRepository } from './swipe-flash.repository.js';
import type { ShareRow, SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveService, type LiveRoomHooks } from './swipe-live.service.js';
import type { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import type { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import type { SwipeNoticesService } from './swipe-notices.service.js';
import type { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const READER = 'reader';

const row = (id: string, hostId: string, over: Partial<ShareRow> = {}): ShareRow => ({
  id,
  hostId,
  title: `title ${id}`,
  audience: 'DECK',
  status: 'LIVE',
  sfuRoom: null,
  host: {
    swipeProfile: { nickname: `nick-${hostId}` },
    adultVerification: { status: 'APPROVED' },
    swipePhotos: [{ id: `photo-${hostId}` }],
  },
  ...over,
});

interface World {
  rows: ShareRow[];
  outOfStanding?: string[];
  blocked?: string[];
  matched?: string[];
  /** Durable kicks of the reader: ids of Lives on the SFU. */
  kicked?: string[];
  /** The room's memory: ids of Lives that removed the reader. */
  roomKicked?: string[];
}

function setup(world: World) {
  const repository = {
    findForShare: vi.fn(async (ids: string[]) => world.rows.filter((r) => ids.includes(r.id))),
    allowedHosts: vi.fn(
      async (ids: string[]) =>
        new Set(ids.filter((id) => !(world.outOfStanding ?? []).includes(id))),
    ),
    blockedAmong: vi.fn(
      async (_reader: string, ids: string[]) =>
        new Set(ids.filter((id) => (world.blocked ?? []).includes(id))),
    ),
    matchedAmong: vi.fn(
      async (_reader: string, ids: string[]) =>
        new Set(ids.filter((id) => (world.matched ?? []).includes(id))),
    ),
  };
  const sfu = {
    registerEnder: vi.fn(),
    kickedAmong: vi.fn(
      async (_reader: string, ids: string[]) =>
        new Set(ids.filter((id) => (world.kicked ?? []).includes(id))),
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
    sfu as unknown as SwipeLiveSfuService,
    {} as SwipeLiveGuestService,
    {
      onChange: vi.fn(),
      plan: vi.fn(async () => false),
      canRecord: vi.fn(async () => false),
      flags: vi.fn(async () => null),
      syncRecording: vi.fn(),
    } as unknown as SwipeLiveRecordingService,
  );
  service.registerRoomHooks({
    isKicked: (streamId: string) => (world.roomKicked ?? []).includes(streamId),
  } as unknown as LiveRoomHooks);
  return { service, repository, sfu };
}

describe('SwipeLiveService.shareCards', () => {
  it('gives the card of each state, one per Live, from the same facts as the Lives list', async () => {
    const world: World = {
      rows: [
        row('on-air', 'h1'),
        row('over', 'h2', { status: 'ENDED' }),
        row('by-team', 'h3', { status: 'ENDED_BY_TEAM' }),
        row('blocked', 'h4'),
        row('matches-closed', 'h5', { audience: 'MATCHES' }),
        row('matches-open', 'h6', { audience: 'MATCHES' }),
        row('standing', 'h7'),
        row('kicked-mesh', 'h8'),
        row('kicked-sfu', 'h9', { sfuRoom: 'kicked-sfu' }),
        row('mine', READER, { status: 'ENDED' }),
      ],
      outOfStanding: ['h7'],
      blocked: ['h4'],
      matched: ['h6'],
      kicked: ['kicked-sfu'],
      roomKicked: ['kicked-mesh'],
    };
    const t = setup(world);
    const cards = await t.service.shareCards(READER, [...world.rows.map((r) => r.id), 'gone'], NOW);
    expect(cards.get('on-air')).toEqual({
      state: 'live',
      live: {
        id: 'on-air',
        title: 'title on-air',
        host: { nickname: 'nick-h1', verified: true, photoId: 'photo-h1' },
      },
    });
    expect(cards.get('over')).toEqual({ state: 'ended', live: { host: { nickname: 'nick-h2' } } });
    expect(cards.get('by-team')?.state).toBe('ended');
    for (const id of [
      'blocked',
      'matches-closed',
      'standing',
      'kicked-mesh',
      'kicked-sfu',
      'gone',
    ]) {
      expect(cards.get(id)).toEqual({ state: 'unavailable' });
    }
    expect(cards.get('matches-open')?.state).toBe('live');
    expect(cards.get('mine')?.state).toBe('ended');
  });

  it('an ended or unavailable card carries nothing but the nickname or nothing at all', async () => {
    const t = setup({
      rows: [row('over', 'h1', { status: 'ENDED' }), row('blocked', 'h2')],
      blocked: ['h2'],
    });
    const cards = await t.service.shareCards(READER, ['over', 'blocked'], NOW);
    expect(JSON.stringify(cards.get('over'))).not.toMatch(/photo|title|viewer|verified|"id"/);
    expect(JSON.stringify(cards.get('blocked'))).toBe('{"state":"unavailable"}');
  });

  it('makes a fixed number of reads whatever the number of cards', async () => {
    const small = setup({ rows: [row('a', 'h1')] });
    await small.service.shareCards(READER, ['a'], NOW);
    const rows = Array.from({ length: 100 }, (_, i) => row(`l${i}`, `h${i}`, { sfuRoom: `l${i}` }));
    const big = setup({ rows });
    await big.service.shareCards(
      READER,
      rows.map((r) => r.id),
      NOW,
    );
    for (const t of [small, big]) {
      expect(t.repository.findForShare).toHaveBeenCalledTimes(1);
      expect(t.repository.allowedHosts).toHaveBeenCalledTimes(1);
      expect(t.repository.blockedAmong).toHaveBeenCalledTimes(1);
      expect(t.repository.matchedAmong).toHaveBeenCalledTimes(1);
      expect(t.sfu.kickedAmong).toHaveBeenCalledTimes(1);
    }
  });

  it('reads one Live once however many messages share it, and nothing for no Live', async () => {
    const t = setup({ rows: [row('a', 'h1')] });
    await t.service.shareCards(READER, ['a', 'a', 'a'], NOW);
    expect(t.repository.findForShare).toHaveBeenCalledWith(['a']);
    t.repository.findForShare.mockClear();
    expect((await t.service.shareCards(READER, [], NOW)).size).toBe(0);
    expect(t.repository.findForShare).not.toHaveBeenCalled();
  });

  it('is computed at the time of the read: the same Live is live, then ended', async () => {
    const world: World = { rows: [row('a', 'h1')] };
    const t = setup(world);
    expect((await t.service.shareCards(READER, ['a'], NOW)).get('a')?.state).toBe('live');
    world.rows = [row('a', 'h1', { status: 'ENDED' })];
    expect((await t.service.shareCards(READER, ['a'], NOW)).get('a')?.state).toBe('ended');
  });
});

describe('SwipeLiveService.mayShare', () => {
  it('is yes only for a Live on air that the sender may open', async () => {
    const t = setup({
      rows: [
        row('ok', 'h1'),
        row('over', 'h2', { status: 'ENDED' }),
        row('blocked', 'h3'),
        row('kicked', 'h4'),
        row('mine', READER),
      ],
      blocked: ['h3'],
      roomKicked: ['kicked'],
    });
    expect(await t.service.mayShare(READER, 'ok', NOW)).toBe(true);
    expect(await t.service.mayShare(READER, 'mine', NOW)).toBe(true);
    for (const id of ['over', 'blocked', 'kicked', 'nothing']) {
      expect(await t.service.mayShare(READER, id, NOW)).toBe(false);
    }
  });
});
