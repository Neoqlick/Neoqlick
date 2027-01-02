import { MAX_VIDEO_SECONDS, type VideoContainer } from './video-probe.js';
import { inputOptions, type VideoInfo } from './video-info.js';

/** A rectangle of pixels of the display frame (rotation and pixel aspect applied), top left origin. */
export interface VideoWindow {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VideoSize {
  width: number;
  height: number;
}

/** The most the encoder writes, in bytes: 60 s at 3 Mbit/s and its sound come to about 24 MB. */
export const MAX_OUTPUT_BYTES = 30_000_000;
/** Threads of the decoder, the filters and the encoder: two, so the API and the website keep the rest. */
const THREADS = '2';

/** The transfer and colour that the tone-mapped and the converted frames are tagged with. */
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];

/**
 * The matrix that turns the source's YUV into RGB: the one the file names, or, when it names none,
 * the one its size implies (high definition is BT.709, smaller is BT.601).
 */
export function sourceMatrix(info: Pick<VideoInfo, 'colorSpace' | 'hdr' | 'height'>): string {
  // The tone-map writes BT.709 whatever the source was.
  if (info.hdr) return 'bt709';
  switch (info.colorSpace) {
    case 'bt709':
      return 'bt709';
    case 'bt2020nc':
    case 'bt2020c':
      return 'bt2020';
    case 'smpte170m':
    case 'bt470bg':
      return 'bt601';
    case 'smpte240m':
      return 'smpte240m';
    case 'fcc':
      return 'fcc';
    default:
      return info.height >= 720 ? 'bt709' : 'bt601';
  }
}

/**
 * Makes the pixels square and turns the frame as the file says, by our own filters and not
 * `ffmpeg`'s auto-rotation, so the geometry is the one we computed and the crop window is of the
 * frame the person saw.
 */
export function uprightFilters(info: VideoInfo): string[] {
  const filters: string[] = [];
  if (info.sar !== 1) {
    filters.push(`scale=${Math.max(1, Math.round(info.width * info.sar))}:${info.height}`);
  }
  filters.push('setsar=1');
  if (info.rotation === 90) filters.push('transpose=clock');
  else if (info.rotation === 270) filters.push('transpose=cclock');
  else if (info.rotation === 180) filters.push('hflip', 'vflip');
  return filters;
}

/** What every frame is tagged with before the encoder sees it: BT.709, limited range. */
const TAGS = 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv';

/** The tone-map of high dynamic range video to BT.709 standard range (on frames already reduced). */
export const TONE_MAP_FILTERS = [
  'zscale=t=linear:npl=100',
  'format=gbrpf32le',
  'zscale=p=bt709',
  'tonemap=tonemap=hable:desat=0',
  'zscale=t=bt709:m=bt709:r=tv',
  'format=yuv420p',
];

function cropFilter(window: VideoWindow | null): string[] {
  return window ? [`crop=${window.width}:${window.height}:${window.left}:${window.top}`] : [];
}

/** Whether the frame rate is brought to 30 (a source that is faster, or whose rate varies). */
export function needsRateCap(info: Pick<VideoInfo, 'fps' | 'variableRate'>): boolean {
  return info.fps > 30.5 || info.variableRate;
}

/**
 * The size the transcode writes: the window as it is, or 720 wide at the shape's ratio when the
 * window is larger; never enlarged, both sides even (the window's sides are multiples of 6x8 or
 * 18x32, so they are).
 */
export function outputSize(window: VideoSize, maxWidth: number, maxHeight: number): VideoSize {
  return window.width > maxWidth
    ? { width: maxWidth, height: maxHeight }
    : { width: window.width, height: window.height };
}

/** The one chain to the final frame: square, turned, cropped, scaled, rate-capped, tone-mapped. */
function baseChain(
  info: VideoInfo,
  window: VideoWindow | null,
  size: VideoSize,
  options: { cap: boolean; reduceTo?: number },
): string[] {
  const filters = [...uprightFilters(info), ...cropFilter(window)];
  const fits = window ? window.width === size.width && window.height === size.height : false;
  if (options.reduceTo !== undefined) {
    // A whole frame for a fingerprint: reduced to fit a square of this side, never enlarged.
    const side = options.reduceTo;
    filters.push(
      `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic`,
    );
  } else if (!fits) {
    filters.push(`scale=${size.width}:${size.height}:flags=lanczos`);
  }
  if (options.cap) filters.push('fps=30');
  if (info.hdr) filters.push(...TONE_MAP_FILTERS);
  return filters;
}

/** The arguments of the transcode of a video. */
export function transcodeArgs(input: {
  container: VideoContainer;
  info: VideoInfo;
  window: VideoWindow;
  size: VideoSize;
  /** The overlay PNG (a Flash's layers), or null. */
  overlayPath: string | null;
  source: string;
  output: string;
}): string[] {
  const { info, window, size } = input;
  const chain = baseChain(info, window, size, { cap: needsRateCap(info) });
  const matrix = sourceMatrix(info);
  const video = `0:${info.streamIndex}`;
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-v',
    'error',
    // The decoder's threads, before the input; the filters' and the encoder's follow.
    '-threads',
    THREADS,
    '-noautorotate',
    // The file's own turn is not passed on: the frames are turned by our filters, and the output
    // must say "not turned".
    `-display_rotation:${input.info.streamIndex}`,
    '0',
    ...inputOptions(input.container),
    '-i',
    input.source,
  ];
  if (input.overlayPath) {
    args.push('-i', input.overlayPath);
    // The layer and the frame meet in RGB, so the colours of the layer are the ones of the photo
    // pipeline; the frame then goes back to BT.709 limited range.
    const graph = [
      `[${video}]${chain.join(',')},scale=in_color_matrix=${matrix},format=gbrp[base]`,
      `[1:v]scale=${size.width}:${size.height}:flags=lanczos,format=gbrap[layer]`,
      `[base][layer]overlay=format=gbrp:eof_action=repeat,scale=out_color_matrix=bt709:out_range=tv,${TAGS},format=yuv420p[out]`,
    ].join(';');
    args.push('-filter_complex', graph, '-filter_complex_threads', THREADS, '-map', '[out]');
  } else {
    const end = `scale=in_color_matrix=${matrix}:out_color_matrix=bt709:out_range=tv,${TAGS},format=yuv420p`;
    args.push('-map', video, '-vf', [...chain, end].join(','), '-filter_threads', THREADS);
  }
  if (info.audioIndex !== null) args.push('-map', `0:${info.audioIndex}`);
  args.push(
    '-t',
    String(MAX_VIDEO_SECONDS),
    '-fs',
    String(MAX_OUTPUT_BYTES),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '26',
    '-maxrate',
    '3M',
    '-bufsize',
    '6M',
    '-profile:v',
    'main',
    // The encoder's banner (its version and settings) is an SEI unit in the stream: no SEI is kept.
    '-bsf:v',
    'filter_units=remove_types=6',
    '-pix_fmt',
    'yuv420p',
    ...BT709,
    '-color_range',
    'tv',
    '-threads',
    THREADS,
  );
  if (info.audioIndex !== null) args.push('-c:a', 'aac', '-b:a', '96k', '-ac', '2');
  args.push(
    '-sn',
    '-dn',
    // Nothing of the camera, the place, the phone, the software or the dates: not in the container,
    // not in a stream, and the muxer writes no version of itself.
    '-map_metadata',
    '-1',
    '-map_metadata:s:v',
    '-1',
    '-map_metadata:s:a',
    '-1',
    '-map_chapters',
    '-1',
    '-fflags',
    '+bitexact',
    '-flags:v',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    // `ffmpeg` still names the encoder in the stream; an empty value removes it.
    '-metadata:s:v',
    'encoder=',
    '-metadata:s:a',
    'encoder=',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    input.output,
  );
  return args;
}

/**
 * The arguments that write one frame as a PNG on stdout: the whole frame reduced (for the
 * fingerprint, never cropped) or the window at the output size (for the cover).
 */
export function frameArgs(input: {
  container: VideoContainer;
  info: VideoInfo;
  at: number;
  source: string;
  /** Cropped and scaled to `size` (the cover); without it, the whole frame reduced to fit `reduceTo`. */
  crop?: { window: VideoWindow; size: VideoSize };
  reduceTo?: number;
}): string[] {
  const { info } = input;
  const chain = input.crop
    ? baseChain(info, input.crop.window, input.crop.size, { cap: false })
    : baseChain(
        info,
        null,
        { width: 0, height: 0 },
        { cap: false, reduceTo: input.reduceTo ?? 720 },
      );
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-threads',
    THREADS,
    '-noautorotate',
    // The file's own turn is not passed on: the frames are turned by our filters, and the output
    // must say "not turned".
    `-display_rotation:${input.info.streamIndex}`,
    '0',
    ...inputOptions(input.container),
    '-ss',
    input.at.toFixed(3),
    '-i',
    input.source,
    '-map',
    `0:${info.streamIndex}`,
    '-frames:v',
    '1',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    [...chain, `scale=in_color_matrix=${sourceMatrix(info)},format=rgb24`].join(','),
    '-filter_threads',
    THREADS,
    '-f',
    'image2pipe',
    '-c:v',
    'png',
    '-',
  ];
}
