import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TILE_CACHE_MAX_BYTES,
  TILE_MIN_KEEP_MS,
  TileDiskCache,
  TurnQueue,
  TurnTimeout,
  diskCode,
} from './swipe-tiles.cache.js';

const DAY = 24 * 60 * 60 * 1000;
const png = (size = 20) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(size),
  ]);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'neoqlick-tiles-spec-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Every file under a folder, as a relative path with forward slashes. */
async function listing(root: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listing(root, path)));
    else out.push(path);
  }
  return out.toSorted();
}

describe('the tile folder', () => {
  it('names a file only by the layer and three whole numbers, never by a member or a token', async () => {
    const clock = { now: () => 1_000_000, sleep: () => Promise.resolve() };
    const cache = new TileDiskCache(dir, TILE_CACHE_MAX_BYTES, clock);
    await cache.write('osm', 15, 17017, 10978, png(), 7 * DAY);
    expect(await listing(dir)).toEqual(['osm/15/17017/10978.png']);
  });

  it('serves what it wrote, whole, and nothing it never had', async () => {
    const clock = { now: () => 1_000_000, sleep: () => Promise.resolve() };
    const cache = new TileDiskCache(dir, TILE_CACHE_MAX_BYTES, clock);
    expect(await cache.read('osm', 15, 1, 2)).toBeNull();
    await cache.write('osm', 15, 1, 2, png(), TILE_MIN_KEEP_MS);
    expect(await cache.read('osm', 15, 1, 2)).toEqual(png());
    expect(await cache.read('osm', 15, 1, 3)).toBeNull();
  });

  it('keeps a tile for the time it was given and fetches it again after', async () => {
    let time = 5_000_000;
    const clock = { now: () => time, sleep: () => Promise.resolve() };
    const cache = new TileDiskCache(dir, TILE_CACHE_MAX_BYTES, clock);
    await cache.write('osm', 15, 1, 2, png(), 7 * DAY);
    time += 7 * DAY - 1000;
    expect(await cache.read('osm', 15, 1, 2)).not.toBeNull();
    time += 2000;
    expect(await cache.read('osm', 15, 1, 2)).toBeNull();
  });

  it('leaves no temporary file after a write, and no half tile when the rename fails', async () => {
    const clock = { now: () => 1_000_000, sleep: () => Promise.resolve() };
    const cache = new TileDiskCache(dir, TILE_CACHE_MAX_BYTES, clock);
    await cache.write('osm', 15, 1, 2, png(), DAY);
    expect((await listing(dir)).every((file) => !file.endsWith('.tmp'))).toBe(true);
    // The final name is a folder: the rename fails after the temporary file was written.
    await mkdir(join(dir, 'osm/15/1/9.png'), { recursive: true });
    await expect(cache.write('osm', 15, 1, 9, png(), DAY)).rejects.toThrow(/\S/);
    const left = await readdir(join(dir, 'osm/15/1'));
    expect(left.toSorted()).toEqual(['2.png', '9.png']);
    expect((await stat(join(dir, 'osm/15/1/9.png'))).isDirectory()).toBe(true);
    expect(await cache.read('osm', 15, 1, 9)).toBeNull();
  });

  it('reports a disk failure by its code alone', async () => {
    const file = join(dir, 'a-file');
    await writeFile(file, 'x');
    const cache = new TileDiskCache(join(file, 'inside'), TILE_CACHE_MAX_BYTES);
    const error = await cache.write('osm', 15, 1, 2, png(), DAY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(diskCode(error)).toMatch(/^E[A-Z]+$/);
    expect(diskCode(new Error('no code'))).toBe('UNKNOWN');
    expect(diskCode(null)).toBe('UNKNOWN');
  });

  it('removes the tiles that expire first when the folder goes over its capacity', async () => {
    let time = 10_000_000;
    const clock = { now: () => time, sleep: () => Promise.resolve() };
    const size = png(92).length;
    const cache = new TileDiskCache(dir, size * 2 + 10, clock);
    await cache.write('osm', 15, 1, 1, png(92), 9 * DAY);
    await cache.write('osm', 15, 1, 2, png(92), 7 * DAY);
    expect(await listing(dir)).toHaveLength(2);
    // The third is over the capacity: the ones that expire first (x=1,y=2, then x=1,y=3) go, though
    // they are fresh, down to 90 % of it.
    await cache.write('osm', 15, 1, 3, png(92), 8 * DAY);
    expect(await listing(dir)).toEqual(['osm/15/1/1.png']);
    time += DAY;
    expect(await cache.read('osm', 15, 1, 2)).toBeNull();
    expect(await cache.read('osm', 15, 1, 1)).not.toBeNull();
  });

  it('frees down to about 90 % when it goes over, so the next writes do not evict again', async () => {
    const clock = { now: () => 10_000_000, sleep: () => Promise.resolve() };
    const size = png(92).length;
    const cache = new TileDiskCache(dir, size * 10 + 5, clock);
    for (let y = 1; y <= 10; y += 1) await cache.write('osm', 15, 1, y, png(92), (20 - y) * DAY);
    expect(await listing(dir)).toHaveLength(10);
    // The eleventh is over: the two that expire first go (nine files are under 90 %, ten are not).
    await cache.write('osm', 15, 1, 11, png(92), 30 * DAY);
    expect(await listing(dir)).toHaveLength(9);
    expect(await listing(dir)).not.toContain('osm/15/1/10.png');
    expect(await listing(dir)).not.toContain('osm/15/1/9.png');
    // There is room again: the tenth file after the eviction does not evict anything.
    await cache.write('osm', 15, 1, 12, png(92), 30 * DAY);
    expect(await listing(dir)).toHaveLength(10);
  });

  it('counts what is already on the disk when it starts', async () => {
    const clock = { now: () => 1_000_000, sleep: () => Promise.resolve() };
    const size = png(92).length;
    await new TileDiskCache(dir, 10 * size, clock).write('osm', 15, 1, 1, png(92), 7 * DAY);
    const again = new TileDiskCache(dir, size * 1.5, clock);
    await again.write('osm', 15, 1, 2, png(92), 8 * DAY);
    expect(await listing(dir)).toEqual(['osm/15/1/2.png']);
    expect(await readFile(join(dir, 'osm/15/1/2.png'))).toEqual(png(92));
  });

  it('holds at most a gigabyte and at least a week', () => {
    expect(TILE_CACHE_MAX_BYTES).toBe(1024 * 1024 * 1024);
    expect(TILE_MIN_KEEP_MS).toBe(7 * DAY);
  });
});

/** A clock the test moves; `sleep` is a timer that fires when the clock reaches it. */
function movingClock() {
  let time = 0;
  const timers: { at: number; fire: () => void }[] = [];
  return {
    now: () => time,
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        timers.push({ at: time + ms, fire: resolve });
      }),
    async advance(ms: number) {
      const target = time + ms;
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        const due = timers.filter((timer) => timer.at <= target).toSorted((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        time = Math.max(time, due.at);
        due.fire();
      }
      time = target;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe('the turn of the tile server', () => {
  it('lets one job run at a time', async () => {
    const c = movingClock();
    const queue = new TurnQueue(0, 60_000, c);
    let running = 0;
    let most = 0;
    const jobs = Array.from({ length: 5 }, () =>
      queue.run(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((resolve) => setImmediate(resolve));
        running--;
      }),
    );
    await c.advance(1);
    await Promise.all(jobs);
    expect(most).toBe(1);
  });

  it('starts jobs at least the gap apart', async () => {
    const c = movingClock();
    const queue = new TurnQueue(500, 60_000, c);
    const starts: number[] = [];
    const jobs = Array.from({ length: 4 }, () =>
      queue.run(() => {
        starts.push(c.now());
        return Promise.resolve();
      }),
    );
    await c.advance(5000);
    await Promise.all(jobs);
    expect(starts).toHaveLength(4);
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(500);
    }
  });

  it('gives up on a request that would wait past its limit, by a timer, and never runs its job', async () => {
    const c = movingClock();
    const queue = new TurnQueue(0, 6000, c);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ran = 0;
    const first = queue.run(async () => {
      ran++;
      await held;
    });
    const second = queue.run(() => {
      ran++;
      return Promise.resolve();
    });
    const outcome = second.then(
      () => 'ran',
      (error: unknown) => (error instanceof TurnTimeout ? 'timeout' : 'other'),
    );
    await c.advance(5999);
    expect(await Promise.race([outcome, Promise.resolve('waiting')])).toBe('waiting');
    await c.advance(2);
    expect(await outcome).toBe('timeout');
    expect(ran).toBe(1);
    release();
    await first;
  });

  it('lets the next request in after one that timed out', async () => {
    const c = movingClock();
    const queue = new TurnQueue(0, 1000, c);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = queue.run(() => held);
    const lost = queue.run(() => Promise.resolve()).catch(() => 'timeout');
    await c.advance(1500);
    expect(await lost).toBe('timeout');
    const third = queue.run(() => Promise.resolve('third'));
    release();
    await first;
    await c.advance(1);
    expect(await third).toBe('third');
  });
});
