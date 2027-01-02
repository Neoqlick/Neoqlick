import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SfuCleanupService } from './sfu-cleanup.service.js';
import type { SfuRevocationService } from './sfu-revocation.service.js';

function make(isTest: boolean, prune = vi.fn(async (_now?: Date) => 3)) {
  const service = new SfuCleanupService(
    { prune } as unknown as SfuRevocationService,
    { isTest } as never,
  );
  return { service, prune };
}

describe('SfuCleanupService', () => {
  it('prunes the revocations that expired, at the time it is given', async () => {
    const { service, prune } = make(true);
    const now = new Date('2027-01-02T10:00:00Z');
    expect(await service.run(now)).toBe(3);
    expect(prune).toHaveBeenCalledWith(now);
  });

  it('never throws: a failure is logged and nothing went', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = make(
      true,
      vi.fn(async () => {
        throw new Error('db down');
      }),
    );
    expect(await service.run()).toBe(0);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('runs at boot and every hour outside tests, and stops at shutdown', () => {
    vi.useFakeTimers();
    const { service, prune } = make(false);
    service.onApplicationBootstrap();
    expect(prune).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    expect(prune).toHaveBeenCalledTimes(2);
    service.onApplicationShutdown();
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(prune).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('does nothing at boot in tests', () => {
    const { service, prune } = make(true);
    service.onApplicationBootstrap();
    expect(prune).not.toHaveBeenCalled();
  });
});
