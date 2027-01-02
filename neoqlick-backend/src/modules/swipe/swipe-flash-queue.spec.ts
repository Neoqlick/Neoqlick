import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlashBusyException, PhotoBusyException, WorkQueue } from './swipe-flash-queue.js';

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
};

describe('WorkQueue', () => {
  afterEach(() => vi.useRealTimers());

  it('runs two at once and the rest in order', async () => {
    const queue = new WorkQueue(2, 8, 10_000);
    const first = gate();
    const order: string[] = [];
    const job = (name: string, wait?: Promise<void>) =>
      queue.run(async () => {
        order.push(`${name}:start`);
        await wait;
        order.push(`${name}:end`);
      });
    const a = job('a', first.opened);
    const b = job('b', first.opened);
    const c = job('c');
    await Promise.resolve();
    expect(queue.load).toEqual({ running: 2, waiting: 1 });
    first.open();
    await Promise.all([a, b, c]);
    expect(order.indexOf('c:start')).toBeGreaterThan(order.indexOf('a:end') - 1);
    expect(queue.load).toEqual({ running: 0, waiting: 0 });
  });

  it('refuses with the answer of its own kind of work', async () => {
    const queue = new WorkQueue(1, 0, 10_000, () => new PhotoBusyException());
    const hold = gate();
    const taken = queue.run(() => hold.opened);
    const refused = await queue.run(async () => 'x').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PhotoBusyException);
    expect((refused as PhotoBusyException).getStatus()).toBe(503);
    expect((refused as PhotoBusyException).getResponse()).toMatchObject({ code: 'PHOTO_BUSY' });
    hold.open();
    await taken;
  });

  it('refuses the ninth waiting request at once with 503 and a code', async () => {
    const queue = new WorkQueue(2, 8, 10_000);
    const hold = gate();
    const work = () => queue.run(() => hold.opened);
    const taken = Array.from({ length: 10 }, work);
    await Promise.resolve();
    const refused = await queue.run(async () => 'x').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(FlashBusyException);
    expect((refused as FlashBusyException).getStatus()).toBe(503);
    hold.open();
    await Promise.all(taken);
  });

  it('refuses one that waits more than 10 seconds and frees its place', async () => {
    vi.useFakeTimers();
    const queue = new WorkQueue(1, 8, 10_000);
    const hold = gate();
    const running = queue.run(() => hold.opened);
    const waiting = queue.run(async () => 'late').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await waiting).toBeInstanceOf(FlashBusyException);
    expect(queue.load.waiting).toBe(0);
    hold.open();
    await running;
  });

  it('frees its slot when the work fails', async () => {
    const queue = new WorkQueue(1, 8, 10_000);
    await expect(queue.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await queue.run(async () => 'ok')).toBe('ok');
    expect(queue.load).toEqual({ running: 0, waiting: 0 });
  });
});
