import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { VideoContainer } from './video-probe.js';

/** How many bytes are read before the type is decided (a whole `ftyp` box, or an EBML header with its doc type). */
export const SNIFF_BYTES = 64;

/** What a part of the request is once its first bytes are read. */
export type SniffedKind = 'image' | 'video' | 'overlay';

/** What the engine leaves on the file multer hands on: a buffer (an image, an overlay) or a path (a video). */
export interface SniffedInfo {
  kind: SniffedKind;
  size: number;
  buffer?: Buffer;
  path?: string;
  container?: VideoContainer;
}

/** The part of multer's file the engine reads and writes. */
export interface SniffedFile {
  fieldname: string;
  stream: Readable;
  /** Set before the first byte is written, so multer removes a partial file on an abort. */
  path?: string;
}

export interface SniffingOptions {
  /** Where videos are written (created when missing). */
  directory: () => string;
  /** `image`, a video container, or undefined for anything else, from the first bytes. */
  classify: (head: Uint8Array) => 'image' | VideoContainer | undefined;
  imageMaxBytes: number;
  videoMaxBytes: number;
  /** The `overlay` part is held in memory up to this size, and nothing else is let through it. */
  overlayMaxBytes: number;
  overlayField?: string;
  errors: {
    /** An image or a video over its limit. */
    tooLarge: () => Error;
    /** An overlay over its size. */
    overlayInvalid: () => Error;
    /** The `file` part is neither an image nor a video. */
    unsupported: () => Error;
    /** The disk refused a write (full, gone). */
    storage: (cause: unknown) => Error;
    /** The client went away in the middle of a part. */
    aborted: () => Error;
  };
  /** The write stream of a video (tests replace it). */
  openOutput?: (path: string) => WriteStream;
}

type Callback = (error?: unknown, info?: SniffedInfo) => void;

/**
 * A multer storage engine that decides by the first bytes. An image (or the `overlay` part) is
 * collected in memory up to its own limit; a video is piped to a file in `directory()` up to its
 * own; anything else is refused before a byte is stored. Multer never calls `_removeFile` for a
 * file the engine itself failed, so every path that calls back with an error has already deleted
 * what it wrote, and `file.path` is set before the first byte so multer can remove a partial file
 * when the request is aborted.
 */
export class SniffingStorage {
  constructor(private readonly options: SniffingOptions) {}

  _handleFile(_req: unknown, file: SniffedFile, cb: Callback): void {
    const { options } = this;
    const { stream } = file;
    const overlay = file.fieldname === (options.overlayField ?? 'overlay');
    let finished = false;
    let decided: SniffedKind | null = overlay ? 'overlay' : null;
    let container: VideoContainer | undefined;
    let head: Buffer[] = [];
    let headBytes = 0;
    let memory: Buffer[] = [];
    let size = 0;
    let out: WriteStream | null = null;
    let path: string | null = null;
    let writing = Promise.resolve();

    /** Calls back once; a failure first stops the stream and deletes what was written. */
    const end = async (error: unknown, info?: SniffedInfo): Promise<void> => {
      if (finished) return;
      finished = true;
      stream.removeListener('data', onData);
      if (error !== undefined && error !== null) {
        stream.pause();
        out?.destroy();
        if (path) {
          await unlink(path).catch(() => undefined);
          file.path = undefined;
        }
      }
      cb(error ?? null, info);
    };

    const fail = (error: unknown): void => void end(error);

    const limitOf = (kind: SniffedKind): number =>
      kind === 'video'
        ? options.videoMaxBytes
        : kind === 'overlay'
          ? options.overlayMaxBytes
          : options.imageMaxBytes;

    const tooLarge = (kind: SniffedKind): Error =>
      kind === 'overlay' ? options.errors.overlayInvalid() : options.errors.tooLarge();

    const openVideo = async (): Promise<void> => {
      await mkdir(options.directory(), { recursive: true });
      // The client may have gone while the folder was made: nothing is created for it.
      if (finished) return;
      path = join(options.directory(), randomUUID());
      // Before the first byte: a request aborted now has this file removed by multer too.
      file.path = path;
      out = (
        options.openOutput ?? ((target) => createWriteStream(target, { flags: 'wx', mode: 0o600 }))
      )(path);
      out.on('error', fail);
    };

    const write = (chunk: Buffer): Promise<void> =>
      new Promise((resolve) => {
        if (!out || finished) return resolve();
        const ok = out.write(chunk, (error) => {
          if (error) fail(options.errors.storage(error));
        });
        if (ok) return resolve();
        out.once('drain', () => resolve());
        out.once('error', () => resolve());
      });

    /** Takes a chunk into its destination, refusing it when the part goes over its limit. */
    const take = async (chunk: Buffer): Promise<void> => {
      if (!decided || finished) return;
      size += chunk.length;
      if (size > limitOf(decided)) return fail(tooLarge(decided));
      if (decided === 'video') await write(chunk);
      else memory.push(chunk);
    };

    const decide = async (): Promise<void> => {
      const first = Buffer.concat(head);
      head = [];
      const found = options.classify(first);
      if (found === undefined) return fail(options.errors.unsupported());
      if (found === 'image') decided = 'image';
      else {
        decided = 'video';
        container = found;
        try {
          await openVideo();
        } catch (error) {
          return fail(options.errors.storage(error));
        }
      }
      await take(first);
    };

    function onData(chunk: Buffer): void {
      // One chunk at a time, in order: the next is taken only when this one is in its place.
      stream.pause();
      writing = writing
        .then(async () => {
          if (finished) return;
          if (decided) await take(chunk);
          else {
            head.push(chunk);
            headBytes += chunk.length;
            if (headBytes >= SNIFF_BYTES) await decide();
          }
        })
        .then(() => {
          if (!finished) stream.resume();
        });
    }

    stream.on('data', onData);
    stream.once('error', () => fail(options.errors.aborted()));
    stream.once('close', () => {
      // A part that closed without its end is an abort (the client went away, or the parser gave up).
      if (!stream.readableEnded) fail(options.errors.aborted());
    });
    stream.once('end', () => {
      void writing.then(async () => {
        if (finished) return;
        // A part that ended before 64 bytes is decided by what it had.
        if (!decided) await decide();
        if (finished || !decided) return;
        if (decided !== 'video') {
          return void end(null, { kind: decided, size, buffer: Buffer.concat(memory) });
        }
        const done = out;
        if (!done || !path) return fail(options.errors.storage(new Error('no output')));
        done.end(() => {
          void end(null, { kind: 'video', size, path: path as string, container });
        });
      });
    });
    // A busboy stream starts paused until read.
    memory = [];
  }

  _removeFile(_req: unknown, file: { path?: string }, cb: (error?: unknown) => void): void {
    if (!file.path) return cb();
    unlink(file.path)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      })
      .then(
        () => cb(),
        (error: unknown) => cb(error),
      );
  }
}
