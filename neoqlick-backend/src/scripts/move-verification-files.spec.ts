import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `link` can be made to fail once, after the test has put a file in the destination itself.
const linkStub = vi.hoisted(() => ({ before: null as null | (() => Promise<void>) }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    link: async (existing: string, created: string) => {
      const before = linkStub.before;
      linkStub.before = null;
      if (before) await before();
      return real.link(existing, created);
    },
  };
});
import { moveFiles } from './move-verification-files.js';

const key = () => `${randomUUID()}.webp`;
const files = async (dir: string) => (await readdir(dir).catch(() => [])).toSorted();

describe('moving the verification photos to the safety volume', () => {
  let root: string;
  let from: string;
  let to: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'nq-move-'));
    from = join(root, 'swipe', 'verification');
    to = join(root, 'safety', 'verification');
    await mkdir(from, { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('moves every photo under the same key, with its bytes, and empties the old folder', async () => {
    const [a, b] = [key(), key()];
    await writeFile(join(from, a), 'first');
    await writeFile(join(from, b), 'second');
    const result = await moveFiles(from, to);
    expect(result.moved.toSorted()).toEqual([a, b].toSorted());
    expect(result.failed).toEqual([]);
    expect(await files(from)).toEqual([]);
    expect(await files(to)).toEqual([a, b].toSorted());
    expect(await readFile(join(to, a), 'utf8')).toBe('first');
  });

  it('writes with mode 0600', async () => {
    const name = key();
    await writeFile(join(from, name), 'x', { mode: 0o644 });
    await moveFiles(from, to);
    // Windows has no file modes; CI checks it on Linux.
    expect(process.platform === 'win32' ? 0o600 : (await stat(join(to, name))).mode & 0o777).toBe(
      0o600,
    );
  });

  it('is idempotent: a second run moves nothing, and a file already there is not a failure', async () => {
    const name = key();
    await writeFile(join(from, name), 'same');
    await moveFiles(from, to);
    const again = await moveFiles(from, to);
    expect(again).toEqual({ moved: [], alreadyThere: [], skipped: [], failed: [] });
    // An interrupted run: copied, source not yet deleted.
    await writeFile(join(from, name), 'same');
    const resumed = await moveFiles(from, to);
    expect(resumed.alreadyThere).toEqual([name]);
    expect(await files(from)).toEqual([]);
  });

  it('never overwrites a different file with the same name, and leaves the source', async () => {
    const name = key();
    await mkdir(to, { recursive: true });
    await writeFile(join(to, name), 'new upload');
    await writeFile(join(from, name), 'old file');
    const result = await moveFiles(from, to);
    expect(result.failed).toEqual([
      { key: name, reason: expect.stringContaining('different file') },
    ]);
    expect(await readFile(join(to, name), 'utf8')).toBe('new upload');
    expect(await files(from)).toEqual([name]);
  });

  it('leaves no temporary file behind, and a stale one from a crash is replaced', async () => {
    const name = key();
    await mkdir(to, { recursive: true });
    await writeFile(join(to, `.moving-${name}`), 'half a fi');
    await writeFile(join(from, name), 'whole file');
    const result = await moveFiles(from, to);
    expect(result.moved).toEqual([name]);
    expect(await files(to)).toEqual([name]);
    expect(await readFile(join(to, name), 'utf8')).toBe('whole file');
  });

  it('removes a stale temporary name that shares an inode with a real key, leaving the key', async () => {
    const name = key();
    await mkdir(to, { recursive: true });
    await writeFile(join(to, name), 'kept');
    await link(join(to, name), join(to, `.moving-${name}`));
    await writeFile(join(from, name), 'kept');
    const result = await moveFiles(from, to);
    expect(result.alreadyThere).toEqual([name]);
    expect(await files(to)).toEqual([name]);
    expect(await readFile(join(to, name), 'utf8')).toBe('kept');
    expect((await stat(join(to, name))).nlink).toBe(1);
  });

  it('removes a stale temporary name even when its source is gone', async () => {
    const name = key();
    await mkdir(to, { recursive: true });
    await writeFile(join(to, `.moving-${name}`), 'half');
    const result = await moveFiles(from, to);
    expect(result).toMatchObject({ moved: [], failed: [] });
    expect(await files(to)).toEqual([]);
  });

  it('when another writer takes the key just before the link: same bytes is "already there", no temporary left', async () => {
    const name = key();
    await writeFile(join(from, name), 'same');
    await mkdir(to, { recursive: true });
    linkStub.before = () => writeFile(join(to, name), 'same');
    const result = await moveFiles(from, to);
    expect(result.alreadyThere).toEqual([name]);
    expect(await files(to)).toEqual([name]);
    expect(await files(from)).toEqual([]);
  });

  it('when another writer takes the key just before the link with different bytes: fails, source kept, nothing replaced', async () => {
    const name = key();
    await writeFile(join(from, name), 'old');
    await mkdir(to, { recursive: true });
    linkStub.before = () => writeFile(join(to, name), 'new upload');
    const result = await moveFiles(from, to);
    expect(result.failed).toHaveLength(1);
    expect(await readFile(join(to, name), 'utf8')).toBe('new upload');
    expect(await files(to)).toEqual([name]);
    expect(await files(from)).toEqual([name]);
  });

  it('never shows a partly written file under the real key', async () => {
    const name = key();
    await mkdir(to, { recursive: true });
    await writeFile(join(from, name), 'x'.repeat(256 * 1024));
    const seen: number[] = [];
    const watcher = setInterval(() => {
      void stat(join(to, name)).then(
        (info) => seen.push(info.size),
        () => undefined,
      );
    }, 0);
    await moveFiles(from, to);
    clearInterval(watcher);
    expect(seen.every((size) => size === 256 * 1024)).toBe(true);
  });

  it('catches an upload that reached the old folder during the first run, on the second', async () => {
    const early = key();
    await writeFile(join(from, early), 'early');
    await moveFiles(from, to);
    const late = key();
    await writeFile(join(from, late), 'late');
    const second = await moveFiles(from, to);
    expect(second.moved).toEqual([late]);
    expect(await files(from)).toEqual([]);
  });

  it('ignores names that are not photo keys', async () => {
    await writeFile(join(from, 'notes.txt'), 'x');
    const result = await moveFiles(from, to);
    expect(result.moved).toEqual([]);
    expect(await files(from)).toEqual(['notes.txt']);
  });

  it('moves back only the photos it is told to (the PAPER rows), leaving the others', async () => {
    const [paper, body] = [key(), key()];
    await mkdir(to, { recursive: true });
    await writeFile(join(to, paper), 'paper');
    await writeFile(join(to, body), 'body');
    const result = await moveFiles(to, from, new Set([paper]));
    expect(result.moved).toEqual([paper]);
    expect(result.skipped).toEqual([body]);
    expect(await files(from)).toEqual([paper]);
    expect(await files(to)).toEqual([body]);
  });

  it('does nothing when the old folder does not exist', async () => {
    const result = await moveFiles(join(root, 'missing'), to);
    expect(result).toEqual({ moved: [], alreadyThere: [], skipped: [], failed: [] });
  });
});
