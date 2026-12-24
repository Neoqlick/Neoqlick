import { describe, expect, it, vi } from 'vitest';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import type { SwipeLiveScheduleRepository } from './swipe-live-schedule.repository.js';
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

const SCHEDULE = '22222222-2222-4222-8222-222222222222';

function setup(
  options: { matches?: number; claimed?: boolean; schedule?: boolean; reminders?: string[] } = {},
) {
  const matches = new Map(people(options.matches ?? 3).map((n) => [`m${n}`, `p${n}`]));
  const state = {
    out: new Set<string>(),
    blocked: new Set<string>(),
    claimed: options.claimed ?? true,
    audience: 'DECK' as 'DECK' | 'MATCHES',
    /** The people who asked to be reminded, by user id. */
    reminders: new Set(options.reminders ?? []),
    /** The matches that ended after the reminder. */
    unmatched: new Set<string>(),
  };
  const repository = {
    claimStartNotified: vi.fn(async () =>
      state.claimed
        ? {
            hostId: HOST,
            audience: state.audience,
            scheduleId: options.schedule ? SCHEDULE : null,
          }
        : null,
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
    matchedAmong: vi.fn(
      async (_host: string, ids: string[]) => new Set(ids.filter((id) => !state.unmatched.has(id))),
    ),
    allowedViewers: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => !state.out.has(id)))),
    blockedAmong: vi.fn(
      async (_host: string, ids: string[]) => new Set(ids.filter((id) => state.blocked.has(id))),
    ),
  };
  const schedules = {
    deleteLinkedBefore: vi.fn(async (_cut: Date) => 0),
    deleteLinked: vi.fn(async () => undefined),
    remindersPage: vi.fn(async (_id: string, after: string | null, take: number) =>
      [...state.reminders]
        .filter((id) => after === null || id > after)
        .toSorted()
        .slice(0, take),
    ),
    remindersAmong: vi.fn(
      async (_id: string, ids: string[]) => new Set(ids.filter((id) => state.reminders.has(id))),
    ),
  };
  const told: string[] = [];
  const push = {
    notify: vi.fn(async (userId: string, ..._rest: unknown[]) => {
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
    schedules as unknown as SwipeLiveScheduleRepository,
    push as unknown as SwipePushService,
  );
  return {
    service,
    repository,
    schedules,
    push,
    told,
    state,
    matches,
    sfu,
    onAirHook: () => onAir,
  };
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

/** People who are not the host's matches: `r0001`, `r0002`... */
const strangers = (count: number) =>
  Array.from({ length: count }, (_, index) => `r${String(index + 1).padStart(4, '0')}`);

const kindsOf = (t: ReturnType<typeof setup>) =>
  t.push.notify.mock.calls.map((call) => `${call[0]}:${call[2]}`);

describe('SwipeLiveStartService: a Live with a schedule', () => {
  it('tells who asked with LIVE_REMINDER and the other matches with LIVE_STARTED, nobody both', async () => {
    const t = setup({ matches: 3, schedule: true, reminders: ['p0002', 'r0001'] });
    await t.service.onAir(LIVE, NOW);
    expect(kindsOf(t).toSorted()).toEqual([
      'p0001:LIVE_STARTED',
      'p0002:LIVE_REMINDER',
      'p0003:LIVE_STARTED',
      'r0001:LIVE_REMINDER',
    ]);
    expect(new Set(t.told).size).toBe(t.told.length);
    expect(t.push.notify).toHaveBeenCalledWith(
      'r0001',
      HOST,
      'LIVE_REMINDER',
      { liveId: LIVE },
      { now: NOW },
    );
  });

  it('tells a person who asked and is not a match, and a match who did not ask only if they are one', async () => {
    const t = setup({ matches: 1, schedule: true, reminders: ['r0001'] });
    await t.service.onAir(LIVE, NOW);
    expect(kindsOf(t).toSorted()).toEqual(['p0001:LIVE_STARTED', 'r0001:LIVE_REMINDER']);
  });

  it('tells no one who asked and is out of standing or has a block with the host, not even with the start', async () => {
    const t = setup({ matches: 3, schedule: true, reminders: ['p0001', 'p0002', 'r0001'] });
    t.state.out.add('p0001');
    t.state.blocked.add('p0002');
    t.state.blocked.add('r0001');
    await t.service.onAir(LIVE, NOW);
    expect(kindsOf(t)).toEqual(['p0003:LIVE_STARTED']);
  });

  it('tells a match that ended after the reminder when the Live is for the deck, and not when it is for matches', async () => {
    const deck = setup({ matches: 0, schedule: true, reminders: ['r0001'] });
    deck.state.unmatched.add('r0001');
    await deck.service.onAir(LIVE, NOW);
    expect(kindsOf(deck)).toEqual(['r0001:LIVE_REMINDER']);

    const matches = setup({ matches: 0, schedule: true, reminders: ['r0001', 'r0002'] });
    matches.state.audience = 'MATCHES';
    matches.state.unmatched.add('r0001');
    await matches.service.onAir(LIVE, NOW);
    expect(kindsOf(matches)).toEqual(['r0002:LIVE_REMINDER']);
    expect(matches.repository.matchedAmong).toHaveBeenCalled();
    // A deck Live reads no match at all for the reminders.
    expect(deck.repository.matchedAmong).not.toHaveBeenCalled();
  });

  it('works in rounds of the batch size, 3 at a time, reading the Live and the people again in each', async () => {
    const total = LIVE_START_BATCH * 2 + 30;
    const t = setup({ matches: 0, schedule: true, reminders: strangers(total) });
    let running = 0;
    let most = 0;
    t.push.notify.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 0));
      running -= 1;
    });
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify).toHaveBeenCalledTimes(total);
    expect(most).toBe(LIVE_START_PARALLEL);
    expect(t.schedules.remindersPage.mock.calls.map((call) => [call[0], call[2]])).toEqual([
      [SCHEDULE, LIVE_START_BATCH],
      [SCHEDULE, LIVE_START_BATCH],
      [SCHEDULE, LIVE_START_BATCH],
    ]);
    expect(t.repository.allowedViewers.mock.calls.map((call) => call[0].length)).toEqual([
      LIVE_START_BATCH,
      LIVE_START_BATCH,
      30,
    ]);
    // The Live is asked before each round of reminders and the one round of matches.
    expect(t.repository.stillOnAir).toHaveBeenCalledTimes(4);
  });

  it('stops everything once the Live ended in the middle: the later reminders and the matches get nothing', async () => {
    const t = setup({
      matches: 2,
      schedule: true,
      reminders: strangers(LIVE_START_BATCH + 10),
    });
    t.repository.stillOnAir.mockResolvedValueOnce({ hostId: HOST, audience: 'DECK' });
    t.repository.stillOnAir.mockResolvedValue(null as never);
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toHaveLength(LIVE_START_BATCH);
    expect(t.told.every((id) => id.startsWith('r'))).toBe(true);
    expect(t.repository.matchesPage).not.toHaveBeenCalled();
    // The card is finished all the same.
    expect(t.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);
  });

  it('skips the matches who asked with one read of the reminders for each page of matches', async () => {
    const t = setup({ matches: LIVE_START_BATCH + 5, schedule: true, reminders: ['p0003'] });
    await t.service.onAir(LIVE, NOW);
    expect(t.schedules.remindersAmong).toHaveBeenCalledTimes(2);
    expect(t.schedules.remindersAmong.mock.calls.map((call) => call[1].length)).toEqual([
      LIVE_START_BATCH,
      5,
    ]);
    expect(kindsOf(t)).toContain('p0003:LIVE_REMINDER');
    expect(kindsOf(t)).not.toContain('p0003:LIVE_STARTED');
  });

  it('reads no reminders for the matches of a Live that has no schedule', async () => {
    const t = setup({ matches: 3 });
    await t.service.onAir(LIVE, NOW);
    expect(t.schedules.remindersPage).not.toHaveBeenCalled();
    expect(t.schedules.remindersAmong).not.toHaveBeenCalled();
    expect(t.schedules.deleteLinked).not.toHaveBeenCalled();
    expect(kindsOf(t).every((entry) => entry.endsWith(':LIVE_STARTED'))).toBe(true);
  });
});

describe('SwipeLiveStartService: the schedule is finished however the round ends', () => {
  it('deletes it when every round was told', async () => {
    const t = setup({ matches: 2, schedule: true, reminders: ['r0001'] });
    await t.service.onAir(LIVE, NOW);
    expect(t.schedules.deleteLinked).toHaveBeenCalledTimes(1);
    expect(t.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);
  });

  it('deletes it when a read fails in the middle, and still never throws', async () => {
    const reminders = setup({ matches: 2, schedule: true, reminders: ['r0001'] });
    reminders.schedules.remindersPage.mockRejectedValue(new Error('database down'));
    await expect(reminders.service.onAir(LIVE, NOW)).resolves.toBeUndefined();
    expect(reminders.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);

    const matches = setup({ matches: 2, schedule: true, reminders: ['r0001'] });
    matches.repository.matchesPage.mockRejectedValue(new Error('database down'));
    await expect(matches.service.onAir(LIVE, NOW)).resolves.toBeUndefined();
    expect(matches.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);
  });

  it('deletes it when the Live is not on air any more at the first round', async () => {
    const t = setup({ schedule: true, reminders: ['r0001'] });
    t.repository.stillOnAir.mockResolvedValue(null as never);
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify).not.toHaveBeenCalled();
    expect(t.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);
  });

  it('only after the last person was told', async () => {
    const t = setup({ matches: 1, schedule: true, reminders: ['r0001'] });
    const order: string[] = [];
    t.push.notify.mockImplementation(async (userId: string) => {
      order.push(`told ${userId}`);
    });
    t.schedules.deleteLinked.mockImplementation(async () => {
      order.push('deleted');
    });
    await t.service.onAir(LIVE, NOW);
    expect(order).toEqual(['told r0001', 'told p0001', 'deleted']);
  });

  it('logs a failed delete and never throws (the sweep takes it later)', async () => {
    const t = setup({ matches: 1, schedule: true });
    t.schedules.deleteLinked.mockRejectedValue(new Error('database down'));
    await expect(t.service.onAir(LIVE, NOW)).resolves.toBeUndefined();
    expect(t.told).toEqual(['p0001']);
  });

  it("deletes nothing when another caller got the claim: the card is that round's", async () => {
    const t = setup({ claimed: false, schedule: true });
    await t.service.onAir(LIVE, NOW);
    expect(t.schedules.deleteLinked).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveStartService: a restart in the middle of a round', () => {
  it('deletes the schedules a dead round had linked, once, before the first claim of the process', async () => {
    const t = setup({ matches: 1 });
    const order: string[] = [];
    t.schedules.deleteLinkedBefore.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      order.push('boot');
      return 2;
    });
    t.repository.claimStartNotified.mockImplementation(async () => {
      order.push('claim');
      return null as never;
    });
    await Promise.all([t.service.onAir(LIVE, NOW), t.service.onAir(LIVE, NOW)]);
    await t.service.onAir(LIVE, NOW);
    expect(order).toEqual(['boot', 'claim', 'claim', 'claim']);
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(1);
  });

  it('does it when the API starts, before any Live is announced', async () => {
    const t = setup();
    t.service.onApplicationBootstrap();
    await t.service.boot();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(1);
    expect(t.repository.claimStartNotified).not.toHaveBeenCalled();
  });

  it('goes on with the round when the clean-up fails: a Live is still announced', async () => {
    const t = setup({ matches: 1 });
    t.schedules.deleteLinkedBefore.mockRejectedValue(new Error('database down'));
    await t.service.onAir(LIVE, NOW);
    expect(t.told).toEqual(['p0001']);
  });

  it('sends nothing of the rest of the round the old process was in: the claim is taken', async () => {
    // The new process meets the Live again (a reconcile at boot): the claim is already written.
    const t = setup({ claimed: false, schedule: true, reminders: strangers(300) });
    await t.service.onAir(LIVE, NOW);
    expect(t.push.notify).not.toHaveBeenCalled();
    expect(t.schedules.remindersPage).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveStartService: a failing round of reminders', () => {
  it('leaves the matches their notice and the schedule deleted, and the ones who asked out of the second round', async () => {
    const t = setup({ matches: 3, schedule: true, reminders: ['p0002'] });
    t.schedules.remindersPage.mockRejectedValue(new Error('database down'));
    await t.service.onAir(LIVE, NOW);
    // p0002 asked, so the matches' round leaves them out; p0001 and p0003 are told.
    expect(kindsOf(t)).toEqual(['p0001:LIVE_STARTED', 'p0003:LIVE_STARTED']);
    expect(t.schedules.deleteLinked).toHaveBeenCalledWith(SCHEDULE);
  });
});

describe('SwipeLiveStartService: the clean-up of the cut rounds is tried again', () => {
  it('on each sweep until it has worked once, and never after', async () => {
    const t = setup();
    t.schedules.deleteLinkedBefore.mockRejectedValueOnce(new Error('database down'));
    t.schedules.deleteLinkedBefore.mockRejectedValueOnce(new Error('database down'));
    await t.service.boot();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(1);
    await t.service.retryCleanup();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(2);
    await t.service.retryCleanup();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(3);
    await t.service.retryCleanup();
    await t.service.retryCleanup();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a clean-up that worked at boot', async () => {
    const t = setup();
    await t.service.boot();
    await t.service.retryCleanup();
    expect(t.schedules.deleteLinkedBefore).toHaveBeenCalledTimes(1);
  });

  it('only ever takes what was claimed before this process started, however late it is tried again', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-25T10:00:00Z'));
      const t = setup();
      t.schedules.deleteLinkedBefore.mockRejectedValueOnce(new Error('database down'));
      await t.service.boot();
      // A round of this process claimed an hour later: its Live is after the cut.
      vi.setSystemTime(new Date('2026-12-25T11:00:00Z'));
      await t.service.retryCleanup();
      const cuts = t.schedules.deleteLinkedBefore.mock.calls.map((call) => call[0].toISOString());
      expect(cuts).toEqual(['2026-12-25T10:00:00.000Z', '2026-12-25T10:00:00.000Z']);
    } finally {
      vi.useRealTimers();
    }
  });
});
