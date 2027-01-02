import { HttpStatus, HttpException, Injectable } from '@nestjs/common';
import { run, PROBE_TIMEOUT_MS, type RunResult } from './ffmpeg.js';
import {
  checkOutput,
  checkSource,
  parseVideoInfo,
  probeArgs,
  type OutputExpectation,
  type VideoInfo,
  type VideoRefusal,
} from './video-info.js';
import { frameArgs, transcodeArgs, type VideoSize, type VideoWindow } from './video-filters.js';
import type { VideoContainer } from './video-probe.js';
import { WorkQueue } from './work-queue.js';

/** The frame of a cover or a fingerprint must come in this long. */
export const FRAME_TIMEOUT_MS = 20_000;
/**
 * How long one transcode may run. It is set from the timing of a 60 s 4K 60 fps HDR clip on the
 * server (the slowest the limits allow), with the queue idle and with the API busy, and a margin.
 */
export const TRANSCODE_TIMEOUT_MS = 10 * 60_000;
/** The probe and the frame of an upload: this many at once, this many waiting, for at most this long. */
export const PROBE_CONCURRENCY = 2;
export const PROBE_QUEUE = 20;
export const PROBE_WAIT_MS = 45_000;

/** The small queue is full or the wait ran out: 503, and nothing was written. */
export class VideoQueueBusyException extends HttpException {
  constructor() {
    super(
      {
        message: 'Videos are being processed: try again in a little while',
        code: 'VIDEO_QUEUE_BUSY',
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

export type Inspection = { info: VideoInfo } | { refusal: VideoRefusal };

/**
 * What the apps do with a video file with `ffprobe` and `ffmpeg`: read it, take a frame of it, turn
 * it into our MP4 and check what came out. The probe and the frame of a request take a turn of a
 * small queue of their own (they run in the request, before anything is stored); the transcode
 * has its own, the shared `VideoQueue`, and is not here.
 */
@Injectable()
export class VideoTools {
  readonly work = new WorkQueue(
    PROBE_CONCURRENCY,
    PROBE_QUEUE,
    PROBE_WAIT_MS,
    () => new VideoQueueBusyException(),
  );

  /** Reads a file the bytes of which named `container`: its video stream, its shape, or why not. */
  inspect(path: string, container: VideoContainer): Promise<Inspection> {
    return this.work.run(async () => {
      let result: RunResult;
      try {
        result = await run('ffprobe', probeArgs(container, path), PROBE_TIMEOUT_MS);
      } catch {
        return { refusal: 'unreadable' as const };
      }
      const info = result.code === 0 ? parseVideoInfo(result.stdout.toString()) : null;
      if (!info) return { refusal: 'unreadable' as const };
      const refusal = checkSource(info);
      return refusal ? { refusal } : { info };
    });
  }

  /** One frame as a PNG, in the request's turn of the small queue; null when there is none to give. */
  frame(input: {
    path: string;
    container: VideoContainer;
    info: VideoInfo;
    at: number;
    crop?: { window: VideoWindow; size: VideoSize };
    reduceTo?: number;
  }): Promise<Buffer | null> {
    return this.work.run(async () => {
      try {
        const result = await run(
          'ffmpeg',
          frameArgs({ ...input, source: input.path }),
          FRAME_TIMEOUT_MS,
          true,
        );
        return result.code === 0 && result.stdout.length > 0 ? result.stdout : null;
      } catch {
        return null;
      }
    });
  }

  /**
   * Turns the source into our MP4 at `output`. `ok` when `ffmpeg` ended well; `log` is the end of what
   * it said (for the log, never for the person). A file it left after a failure is the caller's to delete.
   */
  async transcode(
    input: {
      path: string;
      container: VideoContainer;
      info: VideoInfo;
      window: VideoWindow;
      size: VideoSize;
      overlayPath: string | null;
      output: string;
    },
    signal?: AbortSignal,
    timeoutMs = TRANSCODE_TIMEOUT_MS,
  ): Promise<{ ok: boolean; log: string }> {
    try {
      const result = await run(
        'ffmpeg',
        transcodeArgs({ ...input, source: input.path }),
        timeoutMs,
        true,
        signal,
      );
      return { ok: result.code === 0, log: result.stderr };
    } catch (error) {
      return { ok: false, log: String(error) };
    }
  }

  /** Whether the file at `path` is what the plan meant (see `checkOutput`); null when it is. */
  async verify(path: string, expected: OutputExpectation): Promise<string | null> {
    try {
      const result = await run(
        'ffprobe',
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
        PROBE_TIMEOUT_MS,
      );
      if (result.code !== 0) return 'unreadable output';
      return checkOutput(result.stdout.toString(), expected);
    } catch {
      return 'unreadable output';
    }
  }
}
