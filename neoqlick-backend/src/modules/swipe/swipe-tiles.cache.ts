/**
 * The place tiles' two helpers: a disk cache that holds no member and no position (files named by
 * tile, written whole and renamed, oldest out first over the capacity) and a queue that lets one
 * request at a time go to the tile server, at most one every `minGapMs`.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, utimes, writeFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** The disk cache never holds more than this (a capacity, not a setting). */
export const TILE_CACHE_MAX_BYTES = 1024 ** 3;
/** What an eviction frees down to, as a share of the capacity. */
export const TILE_EVICT_TO = 0.9;
/** A tile is kept at least this long, whatever its own headers say. */
export const TILE_MIN_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** What the cache needs from the clock; a test gives its own. */
export interface TileClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realTileClock: TileClock = {
  now: () => Date.now(),
  // Unreferenced: a timer of a request that already has its turn must not keep a process alive.
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    }),
};

/** A failure of the disk, reduced to its code: a message carries the path, and the path the tile. */
export function diskCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

/**
 * Tiles on disk, one file per tile (`<layer>/<z>/<x>/<y>.png`, numbers only). A file's modification
 * time is the moment it stops being fresh, so no second file says when. A write goes to a temporary
 * name and is renamed, so a crash never leaves half a tile under the real name; over the capacity the
 * files that expire first are removed first. Nothing here knows who asked.
 */
export class TileDiskCache {
  private usedBytes: number | null = null;

  constructor(
    private readonly dir: string,
    private readonly maxBytes: number = TILE_CACHE_MAX_BYTES,
    private readonly clock: TileClock = realTileClock,
  ) {}

  private path(layer: string, z: number, x: number, y: number): string {
    return join(this.dir, layer, String(z), String(x), `${y}.png`);
  }

  /** The tile if it is on disk and still fresh, else null. */
  async read(layer: string, z: number, x: number, y: number): Promise<Buffer | null> {
    const path = this.path(layer, z, x, y);
    try {
      const info = await stat(path);
      if (info.mtimeMs <= this.clock.now()) return null;
      return await readFile(path);
    } catch {
      return null;
    }
  }

  /** Keeps a tile for `keepMs`; throws the disk's error (the caller logs its code only). */
  async write(
    layer: string,
    z: number,
    x: number,
    y: number,
    bytes: Buffer,
    keepMs: number,
  ): Promise<void> {
    const path = this.path(layer, z, x, y);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, bytes);
      await utimes(temporary, new Date(), new Date(this.clock.now() + keepMs));
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    // The first count reads the disk (the new file is on it); later ones add what was written.
    this.usedBytes = this.usedBytes === null ? await this.used() : this.usedBytes + bytes.length;
    if (this.usedBytes > this.maxBytes) await this.evict();
  }

  private async files(): Promise<{ path: string; size: number; expires: number }[]> {
    const out: { path: string; size: number; expires: number }[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.name.endsWith('.png')) {
          const info = await stat(path).catch(() => null);
          if (info) out.push({ path, size: info.size, expires: info.mtimeMs });
        }
      }
    };
    await walk(this.dir);
    return out;
  }

  private async used(): Promise<number> {
    if (this.usedBytes === null) {
      this.usedBytes = (await this.files()).reduce((sum, file) => sum + file.size, 0);
    }
    return this.usedBytes;
  }

  /** The capacity wins over the days a tile is kept: the files that expire first go first. */
  private async evict(): Promise<void> {
    const files = (await this.files()).toSorted((a, b) => a.expires - b.expires);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    // Down to 90 % of the capacity, so the next writes do not each walk the whole tree again.
    const target = this.maxBytes * TILE_EVICT_TO;
    for (const file of files) {
      if (total <= target) break;
      await rm(file.path, { force: true });
      total -= file.size;
    }
    this.usedBytes = total;
  }
}

/** The request could not get its turn in time. */
export class TurnTimeout extends Error {}

/**
 * One job at a time, the next not before `minGapMs` after the previous one began. A request waits at
 * most `maxWaitMs` for its turn (a timer on the waiting request, not a computed number): after that
 * it gives up with `TurnTimeout` and the job never runs.
 */
export class TurnQueue {
  private tail: Promise<void> = Promise.resolve();
  private lastStart = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly minGapMs: number,
    private readonly maxWaitMs: number,
    private readonly clock: TileClock = realTileClock,
  ) {}

  async run<T>(job: () => Promise<T>): Promise<T> {
    const started = this.clock.now();
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    let timer: { cancelled: boolean } | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      const state = { cancelled: false };
      timer = state;
      void this.clock.sleep(this.maxWaitMs).then(() => {
        if (!state.cancelled) resolve('timeout');
      });
    });
    try {
      const turn = await Promise.race([previous.then(() => 'turn' as const), timeout]);
      if (turn === 'timeout') {
        // Keep the chain: the next in line waits for the one before this one, as it would have.
        void previous.then(release);
        throw new TurnTimeout();
      }
      const gap = this.lastStart + this.minGapMs - this.clock.now();
      if (gap > 0) {
        if (this.clock.now() + gap - started > this.maxWaitMs) {
          release();
          throw new TurnTimeout();
        }
        await this.clock.sleep(gap);
      }
      this.lastStart = this.clock.now();
      try {
        return await job();
      } finally {
        release();
      }
    } finally {
      if (timer) timer.cancelled = true;
    }
  }
}
