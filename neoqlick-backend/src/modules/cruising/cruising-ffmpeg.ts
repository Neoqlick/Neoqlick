import { Injectable } from '@nestjs/common';
import { probeVideo, run } from '../../common/media/ffmpeg.js';
import type { ProbeResult } from '../../common/media/video-probe.js';
import { posterArgs, transcodeArgs } from './cruising-media.rules.js';

/** How long each tool may run before it is killed. */
const TRANSCODE_TIMEOUT_MS = 10 * 60_000;
const POSTER_TIMEOUT_MS = 60_000;

/**
 * ffprobe and ffmpeg for Cruising's videos (the runner and the probe are `common/media`'s). Its own
 * provider so the tests can replace it.
 */
@Injectable()
export class CruisingFfmpeg {
  /** The video's duration and size, or null when it isn't a video ffprobe can read. */
  probe(path: string): Promise<ProbeResult | null> {
    return probeVideo(path);
  }

  /** Transcodes `input` into an H.264/AAC MP4 at `output`; throws when ffmpeg fails. */
  async transcode(input: string, output: string): Promise<void> {
    const result = await run('ffmpeg', transcodeArgs(input, output), TRANSCODE_TIMEOUT_MS, true);
    if (result.code !== 0) throw new Error(`ffmpeg failed (${result.code}): ${result.stderr}`);
  }

  /** One frame at `at` seconds, as PNG; throws when there is none. */
  async poster(input: string, at: number): Promise<Buffer> {
    const result = await run('ffmpeg', posterArgs(input, at), POSTER_TIMEOUT_MS, true);
    if (result.code !== 0 || result.stdout.length === 0) {
      throw new Error(`No poster frame (${result.code}): ${result.stderr}`);
    }
    return result.stdout;
  }
}
