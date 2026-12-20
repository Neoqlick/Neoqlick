import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdultQuarantineService,
  JOBS_EVERY_MS,
  JOBS_FIRST_MS,
} from './adult-quarantine.service.js';

function build(isTest = false) {
  const files = {
    deleteExpiredHolds: vi.fn().mockResolvedValue(0),
    deleteExpiredQuarantine: vi.fn().mockResolvedValue(0),
  };
  // Only what the timers touch: the other collaborators are not used by them.
  const service = Object.create(AdultQuarantineService.prototype) as AdultQuarantineService;
  Object.assign(service, { files, config: { isTest }, timers: [] });
  return { service, files };
}

describe('AdultQuarantineService jobs', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs both jobs a few minutes after boot, then every hour', async () => {
    const { service, files } = build();
    service.onApplicationBootstrap();
    expect(files.deleteExpiredHolds).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(JOBS_FIRST_MS - 1);
    expect(files.deleteExpiredQuarantine).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(files.deleteExpiredHolds).toHaveBeenCalledTimes(1);
    expect(files.deleteExpiredQuarantine).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(JOBS_EVERY_MS);
    expect(files.deleteExpiredHolds).toHaveBeenCalledTimes(2);
    expect(files.deleteExpiredQuarantine).toHaveBeenCalledTimes(2);
    service.onApplicationShutdown();
  });

  it('a deploy every few hours still lets the quarantine job run', async () => {
    const { service, files } = build();
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(JOBS_FIRST_MS + 1000);
    service.onApplicationShutdown();
    expect(files.deleteExpiredQuarantine).toHaveBeenCalledTimes(1);
  });

  it('stops everything on shutdown, also before the first run', async () => {
    const { service, files } = build();
    service.onApplicationBootstrap();
    service.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(JOBS_FIRST_MS + 2 * JOBS_EVERY_MS);
    expect(files.deleteExpiredHolds).not.toHaveBeenCalled();
  });

  it('does not schedule anything under test', async () => {
    const { service, files } = build(true);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(JOBS_FIRST_MS + JOBS_EVERY_MS);
    expect(files.deleteExpiredQuarantine).not.toHaveBeenCalled();
  });
});
