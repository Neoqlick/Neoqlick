import { MAX_VIDEO_SECONDS, type VideoContainer } from './video-probe.js';

/** Largest side of a source, in pixels, stored or as displayed. */
export const MAX_SOURCE_SIDE = 4096;
/** Most pixels of a source frame (4096 x 2304). */
export const MAX_SOURCE_PIXELS = 9_437_184;
/** Fastest source, in frames a second. */
export const MAX_SOURCE_FPS = 120;
/** A video longer than this is refused (the encoder cuts at 60 s; a little rounding is let through). */
const MAX_SECONDS_ACCEPTED = MAX_VIDEO_SECONDS + 0.5;

/** The transfer functions of high dynamic range video (PQ and HLG). */
const HDR_TRANSFERS = ['smpte2084', 'arib-std-b67'];

/** What `ffprobe` says about the one video stream we take, with what a phone may hide in it. */
export interface VideoInfo {
  /** The stream to map (`-map 0:<index>`), the first video stream that is not an attached picture. */
  streamIndex: number;
  /** The first audio stream, if any. */
  audioIndex: number | null;
  /** The stored size of a frame. */
  width: number;
  height: number;
  /** The size people see: the rotation of the file and the pixel aspect ratio applied. */
  displayWidth: number;
  displayHeight: number;
  /** Clockwise degrees the player turns the frame: 0, 90, 180 or 270. */
  rotation: 0 | 90 | 180 | 270;
  /** The pixel aspect ratio, 1 for square pixels. */
  sar: number;
  /** Frames a second: the faster of the nominal and the average rate. */
  fps: number;
  /** The frame rate is not constant. */
  variableRate: boolean;
  hdr: boolean;
  /** The colour matrix the file says it has, or null when it says nothing. */
  colorSpace: string | null;
  duration: number;
  /** Rounded to a whole second for display, at least 1. */
  durationSeconds: number;
  hasAudio: boolean;
  /** Tags of the container and of the streams, to tell whether a file carries any. */
  formatTags: Record<string, string>;
}

export type VideoRefusal =
  /** Not a video we can read: no video stream, no size, no length, or a size that makes no sense. */
  | 'unreadable'
  /** Over 60.5 seconds. */
  | 'too-long'
  /** A frame too large, or too fast, for the transcode to take. */
  | 'too-large';

interface RawStream {
  index?: number;
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_aspect_ratio?: string;
  color_transfer?: string;
  color_space?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: { side_data_type?: string; rotation?: number }[];
}

/** `30000/1001` or `25` as a number; 0 for anything else (`0/0` is a stream with no rate). */
export function rational(text: string | undefined): number {
  if (!text) return 0;
  const [top, bottom] = text.split('/');
  const numerator = Number(top);
  const denominator = bottom === undefined ? 1 : Number(bottom);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

/** The pixel aspect ratio of `16:11`, or 1 when it is missing, `0:1` or nonsense. */
function aspect(text: string | undefined): number {
  if (!text) return 1;
  const [top, bottom] = text.split(':');
  const numerator = Number(top);
  const denominator = Number(bottom);
  if (!(numerator > 0) || !(denominator > 0)) return 1;
  const ratio = numerator / denominator;
  // A ratio that no camera makes is a broken file: the frame would be absurd.
  return ratio >= 0.1 && ratio <= 10 ? ratio : 1;
}

/** The clockwise turn a file asks for: the display matrix (new files) or the `rotate` tag (old ones). */
function rotationOf(stream: RawStream): 0 | 90 | 180 | 270 {
  const matrix = stream.side_data_list?.find((data) => data.side_data_type === 'Display Matrix');
  // ffprobe gives the rotation anticlockwise: -90 is a quarter turn clockwise.
  const raw = matrix?.rotation ?? -Number(stream.tags?.rotate ?? 0);
  const degrees = (((Math.round(-raw / 90) * 90) % 360) + 360) % 360;
  return (degrees === 90 || degrees === 180 || degrees === 270 ? degrees : 0) as 0 | 90 | 180 | 270;
}

/**
 * Reads the JSON of `ffprobe -show_format -show_streams`, skipping an attached picture (the cover
 * art of some files is a "video" stream). Null when nothing usable is there.
 */
export function parseVideoInfo(json: string): VideoInfo | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { streams, format } = data as {
    streams?: RawStream[];
    format?: { duration?: string; tags?: Record<string, string> };
  };
  const video = streams?.find(
    (stream) =>
      stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1 && stream.width,
  );
  if (!video || !Number.isInteger(video.index) || !video.width || !video.height) return null;
  const audio = streams?.find((stream) => stream.codec_type === 'audio');
  const duration = Number(format?.duration ?? video.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const rotation = rotationOf(video);
  const sar = aspect(video.sample_aspect_ratio);
  const sideways = rotation === 90 || rotation === 270;
  const squareWidth = Math.max(1, Math.round(video.width * sar));
  const displayWidth = sideways ? video.height : squareWidth;
  const displayHeight = sideways ? squareWidth : video.height;
  const nominal = rational(video.r_frame_rate);
  const average = rational(video.avg_frame_rate);
  const fps = Math.max(nominal, average);
  // A phone that records at a changing rate says so by a nominal rate far from the average.
  const variableRate = nominal > 0 && average > 0 && Math.abs(nominal - average) / nominal > 0.02;
  const space = video.color_space;
  return {
    streamIndex: video.index as number,
    audioIndex: audio && Number.isInteger(audio.index) ? (audio.index as number) : null,
    width: video.width,
    height: video.height,
    displayWidth,
    displayHeight,
    rotation,
    sar,
    fps,
    variableRate,
    hdr: HDR_TRANSFERS.includes(video.color_transfer ?? ''),
    colorSpace: space && space !== 'unknown' ? space : null,
    duration,
    durationSeconds: Math.max(1, Math.round(duration)),
    hasAudio: audio !== undefined,
    formatTags: { ...format?.tags },
  };
}

/** The limits of shape of a source: a 100 MB file can hold a frame the transcode cannot take. */
export function checkSource(info: VideoInfo): VideoRefusal | null {
  if (info.duration > MAX_SECONDS_ACCEPTED) return 'too-long';
  if (
    info.width > MAX_SOURCE_SIDE ||
    info.height > MAX_SOURCE_SIDE ||
    info.displayWidth > MAX_SOURCE_SIDE ||
    info.displayHeight > MAX_SOURCE_SIDE ||
    info.width * info.height > MAX_SOURCE_PIXELS ||
    info.displayWidth * info.displayHeight > MAX_SOURCE_PIXELS ||
    info.fps > MAX_SOURCE_FPS
  ) {
    return 'too-large';
  }
  if (info.fps <= 0) return 'unreadable';
  return null;
}

/** The demuxers `ffprobe` and `ffmpeg` are told to use for each container the bytes named. */
export function demuxerFor(container: VideoContainer): string {
  return container === 'webm' ? 'matroska,webm' : 'mov,mp4,m4a,3gp,3g2,mj2';
}

/**
 * The options that go before every input of a file a person made: the demuxer is the one the first
 * bytes named (ffmpeg never guesses a playlist or a raw device from content), and nothing but a
 * plain file can be opened, so no reference inside the file can reach a URL or another file.
 */
export function inputOptions(container: VideoContainer): string[] {
  return ['-protocol_whitelist', 'file', '-f', demuxerFor(container)];
}

/** The arguments of the probe of a file. */
export function probeArgs(container: VideoContainer, path: string): string[] {
  return [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    ...inputOptions(container),
    path,
  ];
}

/** Tags the MP4 muxer writes by itself, the same for every file: nothing of the person in them. */
const MUXER_TAGS = new Set([
  'handler_name',
  'vendor_id',
  'language',
  'major_brand',
  'minor_version',
  'compatible_brands',
]);

/** What a finished file must be, from the plan that made it. */
export interface OutputExpectation {
  width: number;
  height: number;
  /** The source's duration: the output is at most 60 s and within a second or 3 % of it. */
  sourceDuration: number;
  hasAudio: boolean;
}

/**
 * Whether a file we wrote is what we meant to write: one H.264 video stream of the wanted size, at
 * most one audio stream, 60.5 seconds or less, a length close to the source's and no tag but the
 * muxer's own fixed ones. Returns why not, or null.
 */
export function checkOutput(json: string, expected: OutputExpectation): string | null {
  let data: {
    streams?: (RawStream & { codec_name?: string; pix_fmt?: string })[];
    format?: { duration?: string; tags?: Record<string, string> };
  };
  try {
    data = JSON.parse(json);
  } catch {
    return 'unreadable output';
  }
  const videos = data.streams?.filter((stream) => stream.codec_type === 'video') ?? [];
  const audios = data.streams?.filter((stream) => stream.codec_type === 'audio') ?? [];
  const others = (data.streams?.length ?? 0) - videos.length - audios.length;
  const [video] = videos;
  if (videos.length !== 1 || !video || audios.length > 1 || others !== 0) return 'streams';
  if (video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p') return 'codec';
  if (video.width !== expected.width || video.height !== expected.height) return 'size';
  if (expected.hasAudio !== (audios.length === 1)) return 'audio';
  if (rotationOf(video) !== 0) return 'rotation';
  const duration = Number(data.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SECONDS_ACCEPTED) {
    return 'duration';
  }
  const wanted = Math.min(expected.sourceDuration, MAX_VIDEO_SECONDS);
  if (Math.abs(duration - wanted) > Math.max(1, wanted * 0.03)) return 'length';
  const tags = [
    ...Object.keys(data.format?.tags ?? {}),
    ...Object.keys(video.tags ?? {}),
    ...audios.flatMap((audio) => Object.keys(audio.tags ?? {})),
  ];
  return tags.every((tag) => MUXER_TAGS.has(tag)) ? null : 'tags';
}
