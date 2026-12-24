import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { SwipeFlashRepository } from './swipe-flash.repository.js';
import type { SwipeLiveStartService } from './swipe-live-start.service.js';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import type {
  ScheduleCandidate,
  SwipeLiveScheduleRepository,
} from './swipe-live-schedule.repository.js';
import {
  SCHEDULE_BATCH,
  SCHEDULE_BATCH_MAX,
  SCHEDULE_MINE_PAGE,
  SCHEDULE_PAGE,
  formatCursor,
} from './swipe-live-schedule.rules.js';
import { SwipeLiveScheduleService } from './swipe-live-schedule.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

/**
 * The cards of the Lives to come in the service: the gate and the range, the lists (one card per
 * host, the visibility rule read in a batch, a page that stays full, a cursor that is never null
 * while cards are left), "Remind me" and the team's routes.
 */

const NOW = new Date('2026-12-25T10:00:00.000Z');
const ME = 'me';
const user = { id: ME } as never;
const SOON = new Date('2026-12-26T18:00:00.000Z');
const ID = '11111111-1111-4111-8111-111111111111';

const stateOk = () => ({
  exists: true,
  active: true,
  sharedSuspension: false,
  verified: false,
  livePublicPhoto: true,
  openMinorReport: false,
  profile: {
    termsVersion: SWIPE_TERMS_VERSION,
    suspendedAt: null,
    suspendedUntil: null,
    nickname: 'Ana',
  },
});

/** Candidate `n`: host `h<n>`, a minute later each, so the order of the numbers is the order of the list. */
const candidate = (n: number): ScheduleCandidate => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  hostId: `h${n}`,
  title: `Live ${n}`,
  startsAt: new Date(SOON.getTime() + n * 60_000),
});

function setup(options: { candidates?: ScheduleCandidate[] } = {}) {
  const all = options.candidates ?? [];
  const state = {
    out: new Set<string>(),
    blocked: new Set<string>(),
    reminded: new Set<string>(),
  };
  const repository = {
    findProfile: vi.fn(async () => stateOk().profile),
    create: vi.fn(async (_host: string, title: string, startsAt: Date) => ({
      id: ID,
      title,
      startsAt,
    })),
    mine: vi.fn(
      async (..._args: unknown[]) => [] as { id: string; title: string; startsAt: Date }[],
    ),
    update: vi.fn(
      async (_id: string, _host: string, change: { title?: string; startsAt?: Date }) => ({
        id: ID,
        title: change.title ?? 'kept',
        startsAt: change.startsAt ?? SOON,
      }),
    ),
    removeOwn: vi.fn(async () => undefined),
    nextPerHost: vi.fn(
      async (
        _viewer: string,
        after: { startsAt: Date; id: string } | undefined,
        _floor: Date,
        take: number,
      ) =>
        all
          .filter(
            (row) =>
              !after ||
              row.startsAt.getTime() > after.startsAt.getTime() ||
              (row.startsAt.getTime() === after.startsAt.getTime() && row.id > after.id),
          )
          .slice(0, take),
    ),
    hostCards: vi.fn(
      async (hostIds: string[]) =>
        new Map(
          hostIds.map(
            (id) => [id, { nickname: `n-${id}`, verified: false, photoId: null }] as const,
          ),
        ),
    ),
    remindedAmong: vi.fn(
      async (_user: string, ids: string[]) => new Set(ids.filter((id) => state.reminded.has(id))),
    ),
    upcomingHost: vi.fn(async (_id: string, _floor: Date) => 'h1' as string | null),
    addReminder: vi.fn(async (..._args: unknown[]) => true),
    removeReminder: vi.fn(async () => undefined),
    sweep: vi.fn(async (_before: Date) => 0),
    adminList: vi.fn(async (..._args: unknown[]) => [] as unknown[]),
    adminRemove: vi.fn(async (_id: string) => ({ id: ID, hostId: 'h1' }) as unknown),
  };
  const live = {
    allowedHosts: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => !state.out.has(id)))),
    blockedAmong: vi.fn(
      async (_viewer: string, ids: string[]) => new Set(ids.filter((id) => state.blocked.has(id))),
    ),
  };
  const flash = { authorState: vi.fn(async () => stateOk() as unknown) };
  const activity = { record: vi.fn(async () => undefined) };
  const starts = { retryCleanup: vi.fn(async () => undefined) };
  const service = new SwipeLiveScheduleService(
    repository as unknown as SwipeLiveScheduleRepository,
    live as unknown as SwipeLiveRepository,
    flash as unknown as SwipeFlashRepository,
    { isTest: true } as unknown as AppConfigService,
    activity as unknown as ActivityService,
    starts as unknown as SwipeLiveStartService,
  );
  return { service, repository, live, flash, activity, starts, state };
}

describe('making a scheduled Live', () => {
  it('keeps the title and the time as sent', async () => {
    const t = setup();
    expect(await t.service.create(user, { title: 'Friday', startsAt: SOON }, NOW)).toEqual({
      id: ID,
      title: 'Friday',
      startsAt: SOON.toISOString(),
    });
    expect(t.repository.create).toHaveBeenCalledWith(ME, 'Friday', SOON);
  });

  it("has the start's gate: standing, a nickname and no open MINOR report", async () => {
    const t = setup();
    t.flash.authorState.mockResolvedValue({ ...stateOk(), sharedSuspension: true });
    await expect(t.service.create(user, { title: '', startsAt: SOON }, NOW)).rejects.toMatchObject({
      response: { code: 'ACCOUNT_SUSPENDED' },
    });
    t.flash.authorState.mockResolvedValue({ ...stateOk(), openMinorReport: true });
    await expect(t.service.create(user, { title: '', startsAt: SOON }, NOW)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    t.flash.authorState.mockResolvedValue({
      ...stateOk(),
      profile: { ...stateOk().profile, nickname: null },
    });
    await expect(t.service.create(user, { title: '', startsAt: SOON }, NOW)).rejects.toMatchObject({
      response: { code: 'ACCOUNT_INCOMPLETE' },
    });
    expect(t.repository.create).not.toHaveBeenCalled();
  });

  it('refuses a title that shares a contact, naming the field and never the text', async () => {
    const t = setup();
    const error = await t.service
      .create(user, { title: 'write me at ana@example.com', startsAt: SOON }, NOW)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      errors: [{ path: 'title' }],
    });
    expect(JSON.stringify((error as BadRequestException).getResponse())).not.toContain('ana@');
    expect(t.repository.create).not.toHaveBeenCalled();
  });

  it('accepts a time from 5 minutes to a year ahead and says the field of any other', async () => {
    const t = setup();
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    await t.service.create(user, { title: '', startsAt: at(5 * 60_000) }, NOW);
    await t.service.create(user, { title: '', startsAt: at(365 * 86_400_000) }, NOW);
    expect(t.repository.create).toHaveBeenCalledTimes(2);
    for (const startsAt of [at(5 * 60_000 - 1), at(365 * 86_400_000 + 1), at(-60_000)]) {
      const error = await t.service
        .create(user, { title: '', startsAt }, NOW)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        errors: [{ path: 'startsAt' }],
      });
    }
    expect(t.repository.create).toHaveBeenCalledTimes(2);
  });

  it('is 404 when the account went before the row was written', async () => {
    const t = setup();
    t.repository.create.mockResolvedValue(null as never);
    await expect(t.service.create(user, { title: '', startsAt: SOON }, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('puts no limit on how many a host makes', async () => {
    const t = setup();
    for (let n = 0; n < 60; n++) await t.service.create(user, { title: '', startsAt: SOON }, NOW);
    expect(t.repository.create).toHaveBeenCalledTimes(60);
  });
});

describe("the host's own cards", () => {
  it('lists them soonest first, 50 a page, with a cursor only when there are more', async () => {
    const t = setup();
    const rows = Array.from({ length: SCHEDULE_MINE_PAGE + 1 }, (_, n) => ({
      id: candidate(n + 1).id,
      title: `t${n}`,
      startsAt: new Date(SOON.getTime() + n * 60_000),
    }));
    t.repository.mine.mockResolvedValueOnce(rows);
    const page = await t.service.mine(user, undefined, NOW);
    expect(page.items).toHaveLength(SCHEDULE_MINE_PAGE);
    expect(page.next).toBe(
      formatCursor({
        startsAt: rows[SCHEDULE_MINE_PAGE - 1]!.startsAt,
        id: rows[SCHEDULE_MINE_PAGE - 1]!.id,
      }),
    );
    expect(t.repository.mine.mock.calls[0]![3]).toBe(SCHEDULE_MINE_PAGE + 1);
    t.repository.mine.mockResolvedValueOnce(rows.slice(0, 3));
    expect((await t.service.mine(user, undefined, NOW)).next).toBeNull();
  });

  it('hides a card an hour overdue even before the sweep deleted it', async () => {
    const t = setup();
    await t.service.mine(user, undefined, NOW);
    expect(t.repository.mine.mock.calls[0]![2]).toEqual(new Date(NOW.getTime() - 3_600_000));
  });

  it('changes the card of the host only, with the same gate and range, and 404 when none changed', async () => {
    const t = setup();
    const card = await t.service.update(user, ID, { title: 'New' }, NOW);
    expect(card.title).toBe('New');
    expect(t.repository.update).toHaveBeenCalledWith(ID, ME, { title: 'New', startsAt: undefined });
    await expect(
      t.service.update(user, ID, { startsAt: new Date(NOW.getTime() + 60_000) }, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    t.repository.update.mockResolvedValueOnce(null as never);
    await expect(t.service.update(user, ID, { title: 'x' }, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    t.flash.authorState.mockResolvedValue({ ...stateOk(), openMinorReport: true });
    await expect(t.service.update(user, ID, { title: 'x' }, NOW)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("deletes the host's own and answers nothing whatever was there", async () => {
    const t = setup();
    await expect(t.service.remove(user, ID)).resolves.toBeUndefined();
    expect(t.repository.removeOwn).toHaveBeenCalledWith(ID, ME);
  });
});

describe('the cards of other people', () => {
  it('shows each card with its host and whether the caller asked to be reminded', async () => {
    const rows = [candidate(1), candidate(2)];
    const t = setup({ candidates: rows });
    t.state.reminded.add(rows[1]!.id);
    const page = await t.service.list(user, undefined, NOW);
    expect(page.items).toEqual([
      {
        id: rows[0]!.id,
        title: 'Live 1',
        startsAt: rows[0]!.startsAt.toISOString(),
        host: { nickname: 'n-h1', verified: false, photoId: null },
        reminded: false,
      },
      {
        id: rows[1]!.id,
        title: 'Live 2',
        startsAt: rows[1]!.startsAt.toISOString(),
        host: { nickname: 'n-h2', verified: false, photoId: null },
        reminded: true,
      },
    ]);
    expect(page.next).toBeNull();
  });

  it('leaves out a host out of standing and a block either way, and names neither', async () => {
    const t = setup({ candidates: [1, 2, 3, 4].map(candidate) });
    t.state.out.add('h2');
    t.state.blocked.add('h3');
    const page = await t.service.list(user, undefined, NOW);
    expect(page.items.map((item) => item.host.nickname)).toEqual(['n-h1', 'n-h4']);
    expect(JSON.stringify(page)).not.toContain('h2');
    expect(JSON.stringify(page)).not.toContain('h3');
  });

  it('reads standing and blocks once for a batch, whatever its number of cards', async () => {
    const t = setup({
      candidates: Array.from({ length: SCHEDULE_BATCH }, (_, n) => candidate(n + 1)),
    });
    t.state.out = new Set(['h1']);
    await t.service.list(user, undefined, NOW);
    // One batch of 40 was read, then the empty read that says there are no more.
    expect(t.live.allowedHosts).toHaveBeenCalledTimes(1);
    expect(t.live.blockedAmong).toHaveBeenCalledTimes(1);
    expect(t.live.allowedHosts.mock.calls[0]![0]).toHaveLength(SCHEDULE_BATCH);
    expect(t.repository.hostCards).toHaveBeenCalledTimes(1);
    expect(t.repository.remindedAmong).toHaveBeenCalledTimes(1);
  });

  it('asks the database for the next card of each host with the cursor applied after it', async () => {
    const t = setup({ candidates: [candidate(1)] });
    const after = { startsAt: SOON, id: ID };
    await t.service.list(user, after, NOW);
    expect(t.repository.nextPerHost).toHaveBeenCalledWith(
      ME,
      after,
      new Date(NOW.getTime() - 3_600_000),
      SCHEDULE_BATCH,
    );
  });

  it('fills a page of 20 from the visible ones and goes on after the last one shown', async () => {
    const t = setup({ candidates: Array.from({ length: 30 }, (_, n) => candidate(n + 1)) });
    const page = await t.service.list(user, undefined, NOW);
    expect(page.items).toHaveLength(SCHEDULE_PAGE);
    const last = candidate(SCHEDULE_PAGE);
    expect(page.next).toBe(formatCursor({ startsAt: last.startsAt, id: last.id }));
    const second = await t.service.list(user, { startsAt: last.startsAt, id: last.id }, NOW);
    expect(second.items.map((item) => item.title)).toEqual(
      Array.from({ length: 10 }, (_, n) => `Live ${SCHEDULE_PAGE + n + 1}`),
    );
    expect(second.next).toBeNull();
  });

  it('is not short when the cards that are not for the caller come first: it reads another batch', async () => {
    const rows = Array.from({ length: SCHEDULE_BATCH + 25 }, (_, n) => candidate(n + 1));
    const t = setup({ candidates: rows });
    // Every host of the first batch is out of standing.
    for (let n = 1; n <= SCHEDULE_BATCH; n++) t.state.out.add(`h${n}`);
    const page = await t.service.list(user, undefined, NOW);
    expect(page.items).toHaveLength(SCHEDULE_PAGE);
    expect(page.items[0]!.title).toBe(`Live ${SCHEDULE_BATCH + 1}`);
    expect(t.repository.nextPerHost).toHaveBeenCalledTimes(2);
    const last = candidate(SCHEDULE_BATCH + SCHEDULE_PAGE);
    expect(page.next).toBe(formatCursor({ startsAt: last.startsAt, id: last.id }));
  });

  it('keeps reading batches while the page is not full, even when each has a few visible cards', async () => {
    const rows = Array.from({ length: SCHEDULE_BATCH * 2 }, (_, n) => candidate(n + 1));
    const t = setup({ candidates: rows });
    // 10 visible cards in the first batch and 15 in the second: 25 in all.
    for (const [n, row] of rows.entries()) {
      const visibleOnes = n < 10 || (n >= SCHEDULE_BATCH && n < SCHEDULE_BATCH + 15);
      if (!visibleOnes) t.state.out.add(row.hostId);
    }
    const page = await t.service.list(user, undefined, NOW);
    expect(page.items).toHaveLength(SCHEDULE_PAGE);
    expect(t.repository.nextPerHost).toHaveBeenCalledTimes(2);
    expect(page.items[10]!.title).toBe(`Live ${SCHEDULE_BATCH + 1}`);
  });

  it('stops after the most batches and answers what there is with a cursor from the last card read, never null', async () => {
    const rows = Array.from({ length: SCHEDULE_BATCH * (SCHEDULE_BATCH_MAX + 2) }, (_, n) =>
      candidate(n + 1),
    );
    const t = setup({ candidates: rows });
    // Nothing is for the caller: every host is blocked.
    for (const row of rows) t.state.blocked.add(row.hostId);
    const page = await t.service.list(user, undefined, NOW);
    expect(t.repository.nextPerHost).toHaveBeenCalledTimes(SCHEDULE_BATCH_MAX);
    expect(page.items).toEqual([]);
    const lastRead = rows[SCHEDULE_BATCH * SCHEDULE_BATCH_MAX - 1]!;
    expect(page.next).toBe(formatCursor({ startsAt: lastRead.startsAt, id: lastRead.id }));
    // The last batch read started after the card the one before it ended on.
    const lastAfter = t.repository.nextPerHost.mock.calls.at(-1)![1];
    expect(lastAfter).toEqual({
      startsAt: rows[SCHEDULE_BATCH * (SCHEDULE_BATCH_MAX - 1) - 1]!.startsAt,
      id: rows[SCHEDULE_BATCH * (SCHEDULE_BATCH_MAX - 1) - 1]!.id,
    });
  });

  it('says there is nothing more only when the database has nothing more', async () => {
    const t = setup({ candidates: [] });
    expect(await t.service.list(user, undefined, NOW)).toEqual({ items: [], next: null });
  });

  it('needs the rules accepted for both reads, and reads nothing without them', async () => {
    const t = setup({ candidates: [candidate(1)] });
    t.repository.findProfile.mockResolvedValue(null as never);
    await expect(t.service.list(user, undefined, NOW)).rejects.toMatchObject({
      response: { code: 'TERMS_NOT_ACCEPTED' },
    });
    await expect(t.service.mine(user, undefined, NOW)).rejects.toMatchObject({
      response: { code: 'TERMS_NOT_ACCEPTED' },
    });
    expect(t.repository.nextPerHost).not.toHaveBeenCalled();
  });
});

describe('"Remind me"', () => {
  it('writes the reminder for a card the caller may see', async () => {
    const t = setup();
    await expect(t.service.remind(user, ID, NOW)).resolves.toBeUndefined();
    expect(t.repository.addReminder).toHaveBeenCalledWith(
      ID,
      ME,
      new Date(NOW.getTime() - 3_600_000),
    );
  });

  it('is 404 for a card that is gone or linked, with nothing written', async () => {
    const t = setup();
    t.repository.upcomingHost.mockResolvedValue(null);
    await expect(t.service.remind(user, ID, NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.repository.addReminder).not.toHaveBeenCalled();
  });

  it("is 404 for the caller's own card", async () => {
    const t = setup();
    t.repository.upcomingHost.mockResolvedValue(ME);
    await expect(t.service.remind(user, ID, NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.repository.addReminder).not.toHaveBeenCalled();
  });

  it('is 404 for a host out of standing or with a block either way: the same answer as a card that is not there', async () => {
    const out = setup();
    out.state.out.add('h1');
    const blocked = setup();
    blocked.state.blocked.add('h1');
    for (const t of [out, blocked]) {
      const error = await t.service.remind(user, ID, NOW).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(t.repository.addReminder).not.toHaveBeenCalled();
    }
  });

  it('is 404 when the card was linked between the read and the write', async () => {
    const t = setup();
    t.repository.addReminder.mockResolvedValue(false);
    await expect(t.service.remind(user, ID, NOW)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('puts no limit on how many cards one person asks about', async () => {
    const t = setup();
    for (let n = 0; n < 60; n++) await t.service.remind(user, ID, NOW);
    expect(t.repository.addReminder).toHaveBeenCalledTimes(60);
  });

  it('takes it back with nothing said whether there was one', async () => {
    const t = setup();
    await expect(t.service.unremind(user, ID)).resolves.toBeUndefined();
    expect(t.repository.removeReminder).toHaveBeenCalledWith(ID, ME);
  });
});

describe('the sweep', () => {
  it('deletes what is an hour overdue and logs a failure without throwing', async () => {
    const t = setup();
    await t.service.sweep(NOW);
    expect(t.repository.sweep).toHaveBeenCalledWith(new Date(NOW.getTime() - 3_600_000));
    t.repository.sweep.mockRejectedValue(new Error('database down'));
    await expect(t.service.sweep(NOW)).resolves.toBeUndefined();
  });

  it("tries the boot's clean-up again, also when its own delete failed", async () => {
    const t = setup();
    await t.service.sweep(NOW);
    expect(t.starts.retryCleanup).toHaveBeenCalledTimes(1);
    t.repository.sweep.mockRejectedValue(new Error('database down'));
    await t.service.sweep(NOW);
    expect(t.starts.retryCleanup).toHaveBeenCalledTimes(2);
  });

  it('runs on a timer only outside the tests', () => {
    vi.useFakeTimers();
    try {
      const test = setup();
      test.service.onApplicationBootstrap();
      vi.advanceTimersByTime(180_000);
      expect(test.repository.sweep).not.toHaveBeenCalled();
      const real = new SwipeLiveScheduleService(
        test.repository as unknown as SwipeLiveScheduleRepository,
        test.live as unknown as SwipeLiveRepository,
        test.flash as unknown as SwipeFlashRepository,
        { isTest: false } as unknown as AppConfigService,
        test.activity as unknown as ActivityService,
        test.starts as unknown as SwipeLiveStartService,
      );
      real.onApplicationBootstrap();
      vi.advanceTimersByTime(180_000);
      expect(test.repository.sweep).toHaveBeenCalledTimes(3);
      real.onModuleDestroy();
      vi.advanceTimersByTime(180_000);
      expect(test.repository.sweep).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the team', () => {
  it('lists the cards with the host as the Lives screen shows them and nothing more', async () => {
    const t = setup();
    t.repository.adminList.mockResolvedValue([
      {
        id: ID,
        title: 'Friday',
        startsAt: SOON,
        host: { id: 'h1', email: 'a@neoqlick.test', swipeProfile: { nickname: 'Ana' } },
      },
    ]);
    expect(await t.service.adminList(undefined, NOW)).toEqual({
      items: [
        {
          id: ID,
          title: 'Friday',
          startsAt: SOON.toISOString(),
          host: { id: 'h1', nickname: 'Ana', email: 'a@neoqlick.test' },
        },
      ],
      next: null,
    });
  });

  it("pages the list like the host's own: 50 a page and a cursor only while there are more", async () => {
    const t = setup();
    const rows = Array.from({ length: 51 }, (_, n) => ({
      id: candidate(n + 1).id,
      title: `t${n}`,
      startsAt: new Date(SOON.getTime() + n * 60_000),
      host: { id: 'h1', email: 'a@neoqlick.test', swipeProfile: { nickname: 'Ana' } },
    }));
    t.repository.adminList.mockResolvedValueOnce(rows);
    const page = await t.service.adminList(undefined, NOW);
    expect(page.items).toHaveLength(SCHEDULE_MINE_PAGE);
    expect(page.next).toBe(formatCursor({ startsAt: rows[49]!.startsAt, id: rows[49]!.id }));
    expect(t.repository.adminList.mock.calls[0]![2]).toBe(SCHEDULE_MINE_PAGE + 1);
    t.repository.adminList.mockResolvedValueOnce(rows.slice(0, 2));
    expect((await t.service.adminList(undefined, NOW)).next).toBeNull();
    const after = { startsAt: SOON, id: ID };
    await t.service.adminList(after, NOW);
    expect(t.repository.adminList.mock.calls[2]![1]).toBe(after);
  });

  it('removes a card and records it; 404 and no record when it is gone or linked', async () => {
    const t = setup();
    await t.service.adminRemove({ id: 'admin' } as never, ID);
    expect(t.activity.record).toHaveBeenCalledWith(
      { id: 'admin' },
      expect.objectContaining({ action: 'swipe.live_schedule_removed', targetId: ID }),
    );
    t.repository.adminRemove.mockResolvedValue(null);
    t.activity.record.mockClear();
    await expect(t.service.adminRemove({ id: 'admin' } as never, ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.activity.record).not.toHaveBeenCalled();
  });
});
