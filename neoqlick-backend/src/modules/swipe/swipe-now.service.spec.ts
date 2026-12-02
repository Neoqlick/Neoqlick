import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwipeNowService } from './swipe-now.service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('Now: the timers', () => {
  const start = new Date('2026-12-01T10:00:00.000Z');
  let repository: {
    deleteEnded: ReturnType<typeof vi.fn>;
    deleteLostStanding: ReturnType<typeof vi.fn>;
    clearOldCounters: ReturnType<typeof vi.fn>;
  };

  const build = (isTest: boolean) =>
    new SwipeNowService(
      repository as never,
      {} as never,
      {} as never,
      { isTest } as never,
      {
        register: vi.fn(),
      } as never,
      {} as never,
      { record: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    repository = {
      deleteEnded: vi.fn().mockResolvedValue(0),
      deleteLostStanding: vi.fn().mockResolvedValue(0),
      clearOldCounters: vi.fn().mockResolvedValue(0),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts nothing in the test environment', async () => {
    const service = build(true);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(repository.deleteEnded).not.toHaveBeenCalled();
    expect(repository.clearOldCounters).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('deletes ended availabilities every minute, with the time of the run', async () => {
    const service = build(false);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(repository.deleteEnded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(repository.deleteEnded).toHaveBeenCalledTimes(1);
    expect(repository.deleteEnded).toHaveBeenLastCalledWith(new Date(start.getTime() + MINUTE));
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(repository.deleteEnded).toHaveBeenCalledTimes(3);
    service.onModuleDestroy();
  });

  it('deletes the availabilities of people who lost standing in the same run, with its time', async () => {
    const service = build(false);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(repository.deleteLostStanding).toHaveBeenCalledTimes(1);
    expect(repository.deleteLostStanding).toHaveBeenLastCalledWith(
      new Date(start.getTime() + MINUTE),
    );
    service.onModuleDestroy();
  });

  it('clears counters older than 24 hours every hour', async () => {
    const service = build(false);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(repository.clearOldCounters).toHaveBeenCalledTimes(1);
    expect(repository.clearOldCounters).toHaveBeenLastCalledWith(
      new Date(start.getTime() + HOUR - 24 * HOUR),
    );
    service.onModuleDestroy();
  });

  it('survives a failing run and runs again, and stops when the module is destroyed', async () => {
    repository.deleteEnded.mockRejectedValueOnce(new Error('db down'));
    const service = build(false);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(repository.deleteEnded).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(repository.deleteEnded).toHaveBeenCalledTimes(2);
  });
});
