import { describe, expect, it, vi } from 'vitest';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import {
  LIVE_START_BATCH,
  LIVE_START_PARALLEL,
  SwipeLiveStartService,
} from './swipe-live-start.service.js';
import type { SwipePushService } from './swipe-push.service.js';

const LIVE = '11111111-1111-4111-8111-111111111111';
const HOST = 'host';
const NOW = new Date('2026-12-24T12:00:00Z');

/** Matches of the host, in the order of their ids: partner `p0001` is match `m0001`. */
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'));

function setup(options: { matches?: number; claimed?: boolean } = {}) {
  const matches = new Map(people(options.matches ?? 3).map((n) => [`m${n}`, `p${n}`]));
  const state = {
    out: new Set<string>(),
    blocked: new Set<string>(),
    claimed: options.claimed ?? true,
    audience: 'DECK' as 'DECK' | 'MATCHES',
  };
  const repository = {
    claimStartNotified: vi.fn(async () =>
      state.claimed ? { hostId: HOST, audience: state.audience } : null,
    ),
    stillOnAir: vi.fn(async () =>
      state.claimed ? { hostId: HOST, audience: state.audience } : null,
    ),
    matchesPage: vi.fn(async (_host: string, after: string | null, take: number) =>
      [...matches]
        .filter(([id]) => after === null || id > after)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .slice(0, take)
        .map(([id, partnerId]) => ({ id, partnerId })),
    ),
    allowedViewers: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => !state.out.has(id)))),
    blockedAmong: vi.fn(
      async (_host: string, ids: string[]) => new Set(ids.filter((id) => state.blocked.has(id))),
    ),
  };
  const told: string[] = [];
  const push = {
    notify: vi.fn(async (userId: string) => {
      told.push(userId);
    }),
  };
  let onAir: ((id: string, now: Date) => Promise<void>) | null = null;
  const sfu = {
    registerOnAir: vi.fn((fn: typeof onAir) => {
      onAir = fn;
    }),
  };
  const service = new SwipeLiveStartService(
    sfu as unknown as SwipeLiveSfuService,
    repository as unknown as SwipeLiveRepository,
    push as unknown as SwipePushService,
  );
  return { service, repository, push, told, state, matches, sfu, onAirHook: () => onAir };
}

describe('SwipeLiveStartService', () => {
  it('is what the SFU service calls when the host is on air', async () => {
    const t = setup();
    expect(t.sfu.registerOnAir).toHaveBeenCalledTimes(1);
    await t.onAirHook()!(LIVE, NOW);
    expect(t.told).toEqual(['p0001', 'p0002', 'p0003']);
  });

  it('tells nobody when the claim was taken (a repeated event, a return, a second process)', async () => {
    const t = setup({ claimed: false });
    await t.service.onAir(LIVE, NOW);
    expect(t.repository.claimStartNotified).toHaveBeenCalledWith(LIVE, NOW);
    expect(t.repository.matchesPage).not.toHaveBeenCalled();
    expect(t.push.notify).not.toHaveBeenCalled();
  });

  it('tells each match once, from the host, with the Live and no other data', async () => {
    const t = setup({ matches: 2 });
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify.mock.calls).toEqual([
      ['p0001', HOST, 'LIVE_STARTED', { liveId: LIVE }, { now: NOW }],
      ['p0002', HOST, 'LIVE_STARTED', { liveId: LIVE }, { now: NOW }],
    ]);
  });

  it('skips who is out of standing or has a block with the host, and tells the rest', async () => {
    const t = setup({ matches: 4 });
    t.state.out.add('p0002');
    t.state.blocked.add('p0003');
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toEqual(['p0001', 'p0004']);
  });

  it('tells the matches of a MATCHES Live too: they are the ones who may see it', async () => {
    const t = setup();
    t.state.audience = 'MATCHES';
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toEqual(['p0001', 'p0002', 'p0003']);
  });

  it('works in rounds of the batch size, reading the people again in each one', async () => {
    const total = LIVE_START_BATCH * 2 + 50;
    const t = setup({ matches: total });
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toHaveLength(total);
    expect(new Set(t.told).size).toBe(total);
    expect(t.repository.matchesPage.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [null, LIVE_START_BATCH],
      [`m${String(LIVE_START_BATCH).padStart(4, '0')}`, LIVE_START_BATCH],
      [`m${String(LIVE_START_BATCH * 2).padStart(4, '0')}`, LIVE_START_BATCH],
    ]);
    expect(t.repository.allowedViewers.mock.calls.map((call) => call[0].length)).toEqual([
      LIVE_START_BATCH,
      LIVE_START_BATCH,
      50,
    ]);
    expect(t.repository.stillOnAir).toHaveBeenCalledTimes(3);
  });

  it('asks for no more than a round at once, and tells no more than a few people at once', async () => {
    const t = setup({ matches: LIVE_START_BATCH });
    let running = 0;
    let most = 0;
    t.push.notify.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
    });
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify).toHaveBeenCalledTimes(LIVE_START_BATCH);
    expect(most).toBe(LIVE_START_PARALLEL);
  });

  it('stops at the next round once the Live ended, and tells the earlier rounds only', async () => {
    const t = setup({ matches: LIVE_START_BATCH + 10 });
    t.repository.stillOnAir.mockResolvedValueOnce({ hostId: HOST, audience: 'DECK' });
    t.repository.stillOnAir.mockResolvedValueOnce(null as never);
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toHaveLength(LIVE_START_BATCH);
    expect(t.repository.matchesPage).toHaveBeenCalledTimes(1);
  });

  it('tells nobody when the Live is not on air any more at the first round (host out of standing too)', async () => {
    const t = setup();
    t.repository.stillOnAir.mockResolvedValue(null as never);
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify).not.toHaveBeenCalled();
  });

  it('does not tell a match that ended between the rounds', async () => {
    const t = setup({ matches: LIVE_START_BATCH + 2 });
    // The first round is read and told; the second page no longer has the ended matches.
    t.repository.stillOnAir.mockImplementationOnce(async () => ({
      hostId: HOST,
      audience: 'DECK',
    }));
    t.repository.stillOnAir.mockImplementationOnce(async () => {
      t.matches.delete(`m${String(LIVE_START_BATCH + 1).padStart(4, '0')}`);
      return { hostId: HOST, audience: 'DECK' };
    });
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toHaveLength(LIVE_START_BATCH + 1);
    expect(t.told).not.toContain(`p${String(LIVE_START_BATCH + 1).padStart(4, '0')}`);
  });

  it('never throws: a failed claim, a failed read or a failed person is logged and the rest go on', async () => {
    const claim = setup();
    claim.repository.claimStartNotified.mockRejectedValue(new Error('database down'));
    await expect(claim.service.onAir(LIVE, NOW)).resolves.toBeUndefined();
    expect(claim.push.notify).not.toHaveBeenCalled();

    const read = setup();
    read.repository.matchesPage.mockRejectedValue(new Error('database down'));
    await expect(read.service.onAir(LIVE, NOW)).resolves.toBeUndefined();

    const person = setup();
    person.push.notify.mockImplementation(async (userId: string) => {
      if (userId === 'p0002') throw new Error('push down');
      person.told.push(userId);
    });
    await expect(person.service.onAir(LIVE, NOW)).resolves.toBeUndefined();
    expect(person.told).toEqual(['p0001', 'p0003']);
  });
});
