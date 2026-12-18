import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwipeService } from './swipe.service.js';

/**
 * No scheduled job of Swipe writes `watermarked` or burns a mark into a stored photo. The old job
 * (`watermarkStored`) burned a mark into every photo flagged `watermarked = false`; if it still ran
 * after a release that stores new photos unmarked, a rollback would burn a mark into all of them.
 */
describe('SwipeService scheduled jobs', () => {
  const calls: { path: string; args: unknown[] }[] = [];
  const record = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_target, name) => {
        if (name === 'then' || typeof name === 'symbol') return undefined;
        return record(`${path}.${String(name)}`);
      },
      apply: (_target, _this, args: unknown[]) => {
        calls.push({ path, args });
        return Promise.resolve([]);
      },
    });

  const dependency = (name: string) => record(name) as never;

  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    // The stand-ins return empty lists: the jobs log what they cannot read, which is not the point.
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ran, and none of what it called is about a watermark', async () => {
    const service = new SwipeService(
      dependency('repository'),
      dependency('storage'),
      dependency('activity'),
      dependency('mail'),
      dependency('push'),
      { isTest: false } as never,
      dependency('accounts'),
      dependency('safety'),
      dependency('verification'),
      dependency('adultAdmin'),
      dependency('nowService'),
      dependency('liveService'),
      dependency('photoStore'),
      dependency('flashViews'),
      dependency('flashMod'),
      dependency('flashStorage'),
      dependency('notices'),
      dependency('metrics'),
      { on: vi.fn() } as never,
      dependency('highlights'),
      dependency('archiveUsage'),
      dependency('links'),
    );
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(25 * 60 * 60 * 1000);
    service.onApplicationShutdown();

    // The cleanup ran (its first run is a minute after start, then every 6 hours).
    expect(calls.some((call) => call.path === 'storage.list')).toBe(true);
    expect(calls.map((call) => call.path).filter((path) => /watermark/i.test(path))).toEqual([]);
    expect(
      calls.filter((call) =>
        JSON.stringify(call.args, (_key, value: unknown) => value ?? null).includes('watermarked'),
      ),
    ).toEqual([]);
    expect(Object.getOwnPropertyNames(SwipeService.prototype)).not.toContain('watermarkStored');
  });
});
