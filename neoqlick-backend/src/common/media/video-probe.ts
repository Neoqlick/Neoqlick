/** Pure rules of videos shared by the apps that take them: the container, the probe, the limits. */

/** Largest video received (the request's own limit). */
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
/** Longest video; a little rounding is let through, the transcoder cuts at this length. */
export const MAX_VIDEO_SECONDS = 60;
const DURATION_TOLERANCE = 0.5;

export type VideoContainer = 'mp4' | 'mov' | 'webm';

function startsWith(data: Uint8Array, bytes: number[], offset = 0): boolean {
  return bytes.every((byte, index) => data[offset + index] === byte);
}

function ascii(data: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...data.subarray(from, to));
}

/**
 * The container of a video from its first bytes (the name and Content-Type are never trusted):
 * MP4 and QuickTime start with an `ftyp` box (QuickTime's brand is `qt  `; older ones start with a
 * `moov`, `mdat`, `wide` or `free` atom), WebM with the EBML header and the `webm` doc type.
 * Anything else is not taken as a video. ffprobe reads it afterwards.
 */
export function detectVideoType(head: Uint8Array): VideoContainer | undefined {
  if (head.length >= 12 && ascii(head, 4, 8) === 'ftyp') {
    return ascii(head, 8, 12) === 'qt  ' ? 'mov' : 'mp4';
  }
  if (head.length >= 8 && ['moov', 'mdat', 'wide', 'free'].includes(ascii(head, 4, 8))) {
    return 'mov';
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    return ascii(head, 0, Math.min(head.length, 64)).includes('webm') ? 'webm' : undefined;
  }
  return undefined;
}

export interface ProbeResult {
  /** Seconds, rounded to a whole second for display (at least 1). */
  durationSeconds: number;
  /** The exact duration. */
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

/**
 * Reads `ffprobe -print_format json -show_format -show_streams`. Null when there is no video
 * stream or no duration (not a video we can take).
 */
export function parseProbe(json: string): ProbeResult | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { streams, format } = data as {
    streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[];
    format?: { duration?: string };
  };
  const video = streams?.find((stream) => stream.codec_type === 'video');
  if (!video?.width || !video.height) return null;
  const duration = Number(format?.duration ?? video.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  return {
    duration,
    durationSeconds: Math.max(1, Math.round(duration)),
    width: video.width,
    height: video.height,
    hasAudio: !!streams?.some((stream) => stream.codec_type === 'audio'),
  };
}

/** Whether a probed video is short enough. */
export function videoLengthAllowed(duration: number): boolean {
  return duration <= MAX_VIDEO_SECONDS + DURATION_TOLERANCE;
}

/** Where the poster frame is taken: a second in, or the middle of a shorter video. */
export function posterTime(duration: number): number {
  return Math.min(1, duration / 2);
}
