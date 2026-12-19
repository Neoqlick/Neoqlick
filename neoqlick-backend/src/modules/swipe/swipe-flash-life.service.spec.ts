import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from './swipe-flash-life.service.js';
import type { SwipeRepository } from './swipe.repository.js';
import type { FlashStorage } from './swipe.storage.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function build(nodeEnv: string, repository: Partial<SwipeFlashLifeRepository> = {}) {
  const service = new SwipeFlashLifeService(
    repository as SwipeFlashLifeRepository,
    {} as SwipeRepository,
    { listStrict: async () => [] } as unknown as FlashStorage,
    { nodeEnv } as AppConfigService,
  );
  const jobs = {
    expire: vi.spyOn(service, 'expireFlashes').mockResolvedValue({}),
    catchUp: vi.spyOn(service, 'flashCatchUp').mockResolvedValue({}),
    cleanup: vi.spyOn(service, 'socialCleanup').mockResolvedValue({}),
  };
  return { service, jobs };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the timers of the Flash jobs', () => {
  it('start nothing under test', () => {
    vi.useFakeTimers();
    const { service, jobs } = build('test');
    service.onApplicationBootstrap();
    vi.advanceTimersByTime(48 * HOUR);
    expect(vi.getTimerCount()).toBe(0);
    for (const job of Object.values(jobs)) expect(job).not.toHaveBeenCalled();
  });

  it('run the expiry a minute after the start and every 5 minutes, the catch-up after 5 and every hour, the cleanup after 10 and every 12 hours', () => {
    vi.useFakeTimers();
    const { service, jobs } = build('production');
    service.onApplicationBootstrap();
    vi.advanceTimersByTime(MINUTE - 1);
    expect(jobs.expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(jobs.expire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4 * MINUTE);
    // 5 minutes in: the catch-up's first run, and the expiry's first interval.
    expect(jobs.catchUp).toHaveBeenCalledTimes(1);
    expect(jobs.expire).toHaveBeenCalledTimes(2);
    expect(jobs.cleanup).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * MINUTE);
    expect(jobs.cleanup).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOUR - 10 * MINUTE);
    expect(jobs.catchUp).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(12 * HOUR);
    expect(jobs.cleanup).toHaveBeenCalledTimes(2);
    expect(jobs.expire.mock.calls.length).toBeGreaterThan(150);
  });

  it('stop at shutdown', () => {
    vi.useFakeTimers();
    const { service, jobs } = build('production');
    service.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(6);
    service.onApplicationShutdown();
    vi.advanceTimersByTime(48 * HOUR);
    for (const job of Object.values(jobs)) expect(job).not.toHaveBeenCalled();
  });
});

describe('one run of a job at a time on an instance', () => {
  it('does not start a second run while the first goes on, and starts again after it', async () => {
    let release!: () => void;
    const dueEnds = vi
      .fn<SwipeFlashLifeRepository['dueEnds']>()
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            release = () => resolve([]);
          }),
      )
      .mockResolvedValue([]);
    const repository = {
      dueEnds,
      lostStanding: async () => [],
      filesDue: async () => [],
    } as unknown as SwipeFlashLifeRepository;
    const service = new SwipeFlashLifeService(
      repository,
      {} as SwipeRepository,
      {} as FlashStorage,
      { nodeEnv: 'production' } as AppConfigService,
    );
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const first = service.expireFlashes();
    await Promise.resolve();
    await expect(service.expireFlashes()).resolves.toEqual({});
    expect(dueEnds).toHaveBeenCalledTimes(1);
    release();
    await first;
    await service.expireFlashes();
    expect(dueEnds).toHaveBeenCalledTimes(2);
  });
});

describe("the author's list and its number", () => {
  const ME = 'u-1';
  const NOW = new Date('2026-12-02T12:00:00.000Z');
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'f-1',
    ref: 'FAAAAAAAAA',
    status: 'LIVE',
    viewMode: 'WINDOW',
    audience: 'DECK',
    expiresAt: new Date(NOW.getTime() + HOUR),
    endedAt: null,
    hiddenCause: null,
    _count: { views: 4 },
    altText: null,
    stickerViews: [],
    ...extra,
  });
  const mine = async (rows: unknown[], standing = true) => {
    const authorInStanding = vi.fn(async () => standing);
    const { service } = build('test', {
      mine: vi.fn(async () => rows),
      authorInStanding,
    } as unknown as Partial<SwipeFlashLifeRepository>);
    return { items: (await service.mine(ME, NOW)).items, authorInStanding };
  };

  it('shows the length of the list while the Flash is LIVE, in time and its author in standing', async () => {
    expect((await mine([row()])).items.map((item) => item.views)).toEqual([4]);
    expect((await mine([row({ _count: { views: 0 } })])).items.map((item) => item.views)).toEqual([
      0,
    ]);
  });

  it('shows null for every other state, past the time and a lost standing, and asks nothing when no Flash is live', async () => {
    const past = row({ expiresAt: new Date(NOW.getTime() - 1) });
    for (const status of ['HIDDEN', 'HELD', 'REMOVED', 'EXPIRED']) {
      const found = await mine([row({ status, endedAt: NOW })]);
      expect(found.items.every((item) => item.views === null)).toBe(true);
    }
    expect((await mine([past])).items.map((item) => item.views)).toEqual([null]);
    expect((await mine([row()], false)).items.map((item) => item.views)).toEqual([null]);
    const none = await mine([row({ status: 'EXPIRED', endedAt: NOW })]);
    expect(none.authorInStanding).not.toHaveBeenCalled();
  });

  it('answers the one 404 to an id that is none, before reading anything', async () => {
    const viewersOf = vi.fn();
    const { service } = build('test', {
      viewersOf,
    } as unknown as Partial<SwipeFlashLifeRepository>);
    await expect(service.viewers(ME, 'x', 1, 20, NOW)).rejects.toMatchObject({ status: 404 });
    expect(viewersOf).not.toHaveBeenCalled();
  });
});
