/* eslint-disable no-underscore-dangle -- multer's storage engine API is named with them */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import type { WriteStream } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectImageType } from '../storage/image-type.js';
import {
  SNIFF_BYTES,
  SniffingStorage,
  type SniffedFile,
  type SniffedInfo,
  type SniffingOptions,
} from './sniffing-storage.js';
import { detectVideoType } from './video-probe.js';

const errors = {
  tooLarge: () => new Error('too large'),
  overlayInvalid: () => new Error('overlay invalid'),
  unsupported: () => new Error('unsupported'),
  storage: (cause: unknown) => new Error(`storage: ${String(cause)}`),
  aborted: () => new Error('aborted'),
};

/** A PNG signature and filler, an MP4 `ftyp` box and filler, or bytes that are neither. */
const png = (size: number) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size, 7)]);
const mp4 = (size: number) =>
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(size, 9)]);
const junk = (size: number) => Buffer.alloc(size, 0x41);

describe('SniffingStorage', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'neoqlick-sniff-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const engine = (extra: Partial<SniffingOptions> = {}) =>
    new SniffingStorage({
      directory: () => dir,
      classify: (head) => (detectImageType(head) ? 'image' : detectVideoType(head)),
      imageMaxBytes: 1000,
      videoMaxBytes: 5000,
      overlayMaxBytes: 300,
      errors,
      ...extra,
    });

  /** Runs the engine on a part sent in `chunks`; `then` may act on the stream after they are sent. */
  // eslint-disable-next-line unicorn/consistent-function-scoping
  function handle(
    storage: SniffingStorage,
    chunks: Buffer[],
    options: { field?: string; end?: boolean; after?: (stream: PassThrough) => void } = {},
  ): Promise<{ error?: Error; info?: SniffedInfo; file: SniffedFile }> {
    const stream = new PassThrough();
    const file: SniffedFile = { fieldname: options.field ?? 'file', stream };
    return new Promise((resolve) => {
      storage._handleFile({}, file, (error, info) =>
        resolve({ error: error as Error, info, file }),
      );
      void (async () => {
        for (const chunk of chunks) {
          if (stream.destroyed) return;
          stream.write(chunk);
          await new Promise((next) => setImmediate(next));
        }
        options.after?.(stream);
        if (options.end !== false && !stream.destroyed) stream.end();
      })();
    });
  }

  const files = () => readdir(dir);

  it('keeps an image in memory and writes nothing to the folder', async () => {
    const body = png(200);
    const { error, info } = await handle(engine(), [body]);
    expect(error).toBeNull();
    expect(info).toMatchObject({ kind: 'image', size: body.length });
    expect(info?.buffer?.equals(body)).toBe(true);
    expect(await files()).toEqual([]);
  });

  it('writes a video to its own file, 0600, with the whole body', async () => {
    const body = mp4(3000);
    const { error, info, file } = await handle(engine(), [
      body.subarray(0, 100),
      body.subarray(100),
    ]);
    expect(error).toBeNull();
    expect(info).toMatchObject({ kind: 'video', container: 'mp4', size: body.length });
    expect(file.path).toBe(info?.path);
    expect((await readFile(info!.path!)).equals(body)).toBe(true);
    expect(await files()).toHaveLength(1);
  });

  it('decides a file that arrives one byte at a time by its first 64 bytes, not by the first chunk', async () => {
    const body = mp4(200);
    const bytes = [...body].map((byte) => Buffer.from([byte]));
    const { error, info } = await handle(engine(), bytes);
    expect(error).toBeNull();
    expect(info?.kind).toBe('video');
    expect((await readFile(info!.path!)).equals(body)).toBe(true);
    // Fewer than 64 bytes before the type is known: nothing is written until it is.
    expect(SNIFF_BYTES).toBe(64);
  });

  it('decides a part that ends before 64 bytes by what it had', async () => {
    const tiny = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom')]);
    const { error, info } = await handle(engine(), [tiny]);
    expect(error).toBeNull();
    expect(info).toMatchObject({ kind: 'video', size: tiny.length });
  });

  it('refuses a part that is neither, with nothing written', async () => {
    const { error } = await handle(engine(), [junk(500)]);
    expect(error?.message).toBe('unsupported');
    expect(await files()).toEqual([]);
  });

  it('refuses an image over its own limit and a video over its own, deleting the partial file first', async () => {
    const image = await handle(engine(), [png(1500)]);
    expect(image.error?.message).toBe('too large');
    expect(await files()).toEqual([]);
    const sizes: number[] = [];
    const video = await handle(
      engine({ openOutput: undefined }),
      [mp4(2000), mp4(2000), mp4(2000)],
      {
        after: () => sizes.push(1),
      },
    );
    expect(video.error?.message).toBe('too large');
    // The file is gone before the callback runs, and multer is told there is nothing to remove.
    expect(await files()).toEqual([]);
    expect(video.file.path).toBeUndefined();
  });

  it('holds the overlay part to its size in the engine, with its own error', async () => {
    const small = await handle(engine(), [png(100)], { field: 'overlay' });
    expect(small.info).toMatchObject({ kind: 'overlay' });
    const big = await handle(engine(), [png(400)], { field: 'overlay' });
    expect(big.error?.message).toBe('overlay invalid');
    // Whatever it is: the overlay is not sniffed, the service reads it.
    const odd = await handle(engine(), [junk(100)], { field: 'overlay' });
    expect(odd.info?.kind).toBe('overlay');
  });

  it('deletes its file when the disk refuses a write, before it calls back', async () => {
    let target = '';
    const full = (path: string) => {
      target = path;
      return new Writable({
        write(_chunk, _encoding, callback) {
          writeFile(path, 'partial').then(() =>
            callback(
              Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
            ),
          );
        },
      }) as unknown as WriteStream;
    };
    const { error, file } = await handle(engine({ openOutput: full }), [mp4(500)]);
    expect(error?.message).toContain('ENOSPC');
    expect(target).not.toBe('');
    expect(await files()).toEqual([]);
    expect(file.path).toBeUndefined();
  });

  it('sets file.path before the first byte is written', async () => {
    let seen: string | undefined;
    let owner: SniffedFile | undefined;
    const storage = engine({
      openOutput: () => {
        seen = owner?.path;
        return new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        }) as unknown as WriteStream & { path: string };
      },
    });
    const stream = new PassThrough();
    owner = { fieldname: 'file', stream };
    const done = new Promise<void>((resolve) => storage._handleFile({}, owner!, () => resolve()));
    stream.end(mp4(200));
    await done;
    expect(seen).toBeDefined();
    expect(seen).toContain(dir);
  });

  it('removes the partial file when the client goes away in the middle of a video', async () => {
    const { error, file } = await handle(engine(), [mp4(1000), mp4(1000)], {
      end: false,
      after: (stream) => stream.destroy(new Error('socket hang up')),
    });
    expect(error?.message).toBe('aborted');
    expect(await files()).toEqual([]);
    expect(file.path).toBeUndefined();
  });

  it('removes what it wrote through _removeFile, and again without complaint', async () => {
    const { info } = await handle(engine(), [mp4(300)]);
    const storage = engine();
    await new Promise<void>((resolve, reject) =>
      storage._removeFile({}, { path: info!.path }, (e) => (e ? reject(e) : resolve())),
    );
    expect(await files()).toEqual([]);
    await new Promise<void>((resolve, reject) =>
      storage._removeFile({}, { path: info!.path }, (e) => (e ? reject(e) : resolve())),
    );
    await new Promise<void>((resolve, reject) =>
      storage._removeFile({}, {}, (e) => (e ? reject(e) : resolve())),
    );
  });
});
