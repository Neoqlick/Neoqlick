import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demuxerFor } from '../../common/media/video-info.js';
import { detectVideoType, type VideoContainer } from '../../common/media/video-probe.js';
import {
  PROBE_CONCURRENCY,
  PROBE_WAIT_MS,
  VideoQueueBusyException,
  VideoTools,
  type Inspection,
} from '../../common/media/video-tools.js';
import type { VideoInfo } from '../../common/media/video-info.js';
import {
  FLASH_VIDEO,
  PROFILE_VIDEO,
  makeVideoCover,
  planVideo,
  type VideoPlan,
  type VideoShape,
} from './swipe-video.js';

/**
 * The library on real files: clips made with `ffmpeg` in the shapes phones make them (turned,
 * HDR, variable rate, silent, with several streams, with a place and a title, broken, lying about
 * their type), turned into our MP4 and read again with `ffprobe` and decoded.
 *
 * It needs `ffmpeg` with `zscale` and `libx265`. Where it is missing the specs are skipped, except
 * in CI (`REQUIRE_FFMPEG=1`), where a missing tool is a failure: a skipped test proves nothing.
 */
function toolsAvailable(): boolean {
  const version = spawnSync('ffmpeg', ['-version']);
  if (version.status !== 0) return false;
  const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters']).stdout?.toString() ?? '';
  const encoders = spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout?.toString() ?? '';
  return (
    /\bzscale\b/.test(filters) &&
    /\btonemap\b/.test(filters) &&
    /\blibx265\b/.test(encoders) &&
    /\blibx264\b/.test(encoders)
  );
}

const ready = toolsAvailable();
const required = process.env.REQUIRE_FFMPEG === '1';

describe.runIf(required && !ready)('ffmpeg for the video specs', () => {
  it('is installed with zscale, tonemap, libx264 and libx265', () => {
    expect(ready).toBe(true);
  });
});

/** Runs `ffmpeg` to make a fixture; the fixture is never the thing under test. */
function ff(...args: string[]): void {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], {
    maxBuffer: 1 << 24,
  });
  if (result.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${result.stderr}`);
}

function probe(path: string): {
  streams: Record<string, string | number | undefined>[];
  format: { duration?: string; tags?: Record<string, string> };
} {
  const result = spawnSync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    path,
  ]);
  return JSON.parse(result.stdout.toString());
}

describe.runIf(ready)('Swipe videos: the media library on real files (ffmpeg)', () => {
  let dir: string;
  const tools = new VideoTools();
  const path = (name: string) => join(dir, name);

  /** Left half red, right half blue: a crop or a turn that goes wrong shows in the colour. */
  const HALVES =
    'color=c=blue:s=1280x720:r=30:d=3,drawbox=x=0:y=0:w=640:h=720:color=red:t=fill,format=yuv420p';
  const SINE = 'sine=frequency=440:duration=3';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'neoqlick-video-'));
    // A plain landscape clip with sound: test pattern, 1280x720, 30 fps, BT.709.
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      SINE,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-colorspace',
      'bt709',
      '-c:a',
      'aac',
      '-shortest',
      path('plain.mp4'),
    );
    ff(
      '-f',
      'lavfi',
      '-i',
      HALVES,
      '-f',
      'lavfi',
      '-i',
      SINE,
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      '-shortest',
      path('halves.mp4'),
    );
    // A phone held upright: the frames are stored sideways and the file says to turn them.
    ff('-display_rotation:v:0', '90', '-i', path('halves.mp4'), '-c', 'copy', path('rotated.mp4'));
    // Non-square pixels: 960x720 stored, shown 1280x720 (pixel aspect 4:3).
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=960x720:rate=30:duration=3',
      '-vf',
      'setsar=4/3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('anamorphic.mp4'),
    );
    // Non-square pixels and a turn together: 960x720 stored with pixel aspect 4:3, turned a quarter.
    ff(
      '-display_rotation:v:0',
      '90',
      '-i',
      path('anamorphic.mp4'),
      '-c',
      'copy',
      path('anamorphic-turned.mp4'),
    );
    // HLG HEVC 10-bit 4K at 60 fps: what a recent phone makes.
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=3840x2160:rate=60:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=2',
      '-vf',
      'format=yuv420p10le',
      '-c:v',
      'libx265',
      '-preset',
      'ultrafast',
      '-tag:v',
      'hvc1',
      '-x265-params',
      'colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:range=limited:log-level=error',
      '-c:a',
      'aac',
      '-shortest',
      path('hdr.mp4'),
    );
    // A changing frame rate: frames dropped at irregular times.
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x480:rate=60:duration=4',
      '-vf',
      "select='lt(mod(n,7),3)'",
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('vfr.mp4'),
    );
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x480:rate=120:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('fast.mp4'),
    );
    // No sound at all.
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-an',
      path('silent.mp4'),
    );
    // Cover art first (an attached picture), two videos, two sounds and a subtitle track.
    await sharp({ create: { width: 320, height: 320, channels: 3, background: '#00ff00' } })
      .png()
      .toFile(path('art.png'));
    ff(
      '-i',
      path('art.png'),
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      SINE,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=3',
      '-map',
      '0:v',
      '-map',
      '1:v',
      '-map',
      '2:v',
      '-map',
      '3:a',
      '-map',
      '4:a',
      '-c:v:0',
      'png',
      '-disposition:v:0',
      'attached_pic',
      '-c:v:1',
      'libx264',
      '-c:v:2',
      'libx264',
      '-pix_fmt:v:1',
      'yuv420p',
      '-pix_fmt:v:2',
      'yuv420p',
      '-c:a',
      'aac',
      '-t',
      '3',
      path('multi.mp4'),
    );
    // Place, title, author and phone in the container and the streams.
    ff(
      '-i',
      path('plain.mp4'),
      '-c',
      'copy',
      '-metadata',
      'location=+40.4168-003.7038/',
      '-metadata',
      'com.apple.quicktime.location.ISO6709=+40.4168-003.7038+000.000/',
      '-metadata',
      'title=Secret title',
      '-metadata',
      'artist=A Person',
      '-metadata',
      'comment=Pixel 9',
      '-metadata',
      'creation_time=2020-05-05T10:00:00Z',
      '-metadata:s:v',
      'handler_name=Android phone',
      '-metadata:s:a',
      'handler_name=Phone audio',
      path('tagged.mp4'),
    );
    // A clip that is black for its first 1.6 seconds (a fade-in).
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=5',
      '-vf',
      "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='lt(t,1.6)',format=yuv420p",
      '-c:v',
      'libx264',
      path('fade.mp4'),
    );
    // Too long (70 s, tiny), too wide, too fast.
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=5:duration=70',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('long.mp4'),
    );
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=4200x64:rate=5:duration=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('wide.mp4'),
    );
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x120:rate=240:duration=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path('rate.mp4'),
    );
    // Broken: cut in the middle (the index is at the end), and garbage behind a real header.
    const whole = await readFile(path('plain.mp4'));
    await writeFile(path('cut.mp4'), whole.subarray(0, 4000));
    await writeFile(
      path('garbage.mp4'),
      Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from('ftypisom'),
        Buffer.alloc(5000, 0xab),
      ]),
    );
    // A layer the size of the composer's (1080x1920): a solid yellow square in the middle.
    const layer = await sharp({
      create: {
        width: 1080,
        height: 1920,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 300, height: 300, channels: 3, background: '#ffe600' },
          })
            .png()
            .toBuffer(),
          left: 390,
          top: 810,
        },
      ])
      .png()
      .toBuffer();
    await writeFile(path('layer.png'), layer);
    await writeFile(
      path('playlist.mp4'),
      'ffconcat version 1.0\nfile /etc/passwd\nfile http://127.0.0.1/x\n',
    );
  }, 240_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Reads a fixture the way the upload does: the container comes from its first bytes. */
  async function read(
    name: string,
  ): Promise<{ container: VideoContainer; inspection: Inspection }> {
    const head = (await readFile(path(name))).subarray(0, 64);
    const container = detectVideoType(head) ?? 'mp4';
    return { container, inspection: await tools.inspect(path(name), container) };
  }

  async function infoOf(name: string): Promise<{ container: VideoContainer; info: VideoInfo }> {
    const { container, inspection } = await read(name);
    if (!('info' in inspection)) throw new Error(`${name}: ${JSON.stringify(inspection)}`);
    return { container, info: inspection.info };
  }

  async function planOf(
    name: string,
    crop?: { x: number; y: number; w: number; h: number },
    shape: VideoShape = PROFILE_VIDEO,
  ): Promise<{ plan: VideoPlan; source: string }> {
    const { container, info } = await infoOf(name);
    const plan = await planVideo(tools, { path: path(name), container, info, crop, shape });
    if (typeof plan === 'string') throw new Error(`${name}: ${plan}`);
    return { plan, source: path(name) };
  }

  /** Turns a planned video into our MP4 and checks it as the job will. */
  async function convert(
    name: string,
    plan: VideoPlan,
    overlayPath: string | null = null,
  ): Promise<string> {
    const output = path(`out-${name}-${Math.random().toString(36).slice(2)}.mp4`);
    const { ok, log } = await tools.transcode({
      path: path(name),
      container: plan.container,
      info: plan.info,
      window: plan.window,
      size: plan.size,
      overlayPath,
      output,
    });
    expect({ ok, log: ok ? undefined : log }).toEqual({ ok: true, log: undefined });
    const why = await tools.verify(output, {
      width: plan.size.width,
      height: plan.size.height,
      sourceDuration: plan.info.duration,
      hasAudio: plan.info.hasAudio,
    });
    expect({ why, probed: why === null ? undefined : probe(output) }).toEqual({
      why: null,
      probed: undefined,
    });
    return output;
  }

  /** One frame of our output, decoded. */
  // eslint-disable-next-line unicorn/consistent-function-scoping
  function frameOf(file: string, at = 0.5): Buffer {
    const result = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        String(at),
        '-i',
        file,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        '-',
      ],
      { maxBuffer: 1 << 26 },
    );
    return result.stdout;
  }

  // eslint-disable-next-line unicorn/consistent-function-scoping
  async function mean(
    png: Buffer,
    region?: { left: number; top: number; width: number; height: number },
  ) {
    // `stats` looks at the image as it was read, so the region is cut first.
    const cut = region ? await sharp(png).extract(region).png().toBuffer() : png;
    const { channels } = await sharp(cut).removeAlpha().stats();
    return channels.map((channel) => channel.mean);
  }

  // ---- What each file is ---------------------------------------------------------------------

  it('reads a plain clip: a size, a length, a rate and its sound', async () => {
    const { info } = await infoOf('plain.mp4');
    expect(info).toMatchObject({
      width: 1280,
      height: 720,
      displayWidth: 1280,
      displayHeight: 720,
      rotation: 0,
      hdr: false,
      hasAudio: true,
      variableRate: false,
    });
    expect(info.fps).toBeCloseTo(30, 0);
    expect(info.durationSeconds).toBe(3);
  });

  it('reads a turned file as the player shows it, and a wide-pixel file with square pixels', async () => {
    const turned = (await infoOf('rotated.mp4')).info;
    expect([turned.width, turned.height]).toEqual([1280, 720]);
    expect([turned.displayWidth, turned.displayHeight]).toEqual([720, 1280]);
    expect([90, 270]).toContain(turned.rotation);
    const wide = (await infoOf('anamorphic.mp4')).info;
    expect([wide.width, wide.height, wide.displayWidth, wide.displayHeight]).toEqual([
      960, 720, 1280, 720,
    ]);
  });

  it('reads HDR, a changing rate, a fast rate and the lack of sound', async () => {
    const hdr = (await infoOf('hdr.mp4')).info;
    expect([hdr.hdr, hdr.width, hdr.height]).toEqual([true, 3840, 2160]);
    expect(hdr.fps).toBeCloseTo(60, 0);
    expect((await infoOf('vfr.mp4')).info.variableRate).toBe(true);
    expect((await infoOf('silent.mp4')).info.hasAudio).toBe(false);
  });

  it('takes the first real video stream and the first sound of a file with several', async () => {
    const { info } = await infoOf('multi.mp4');
    const streams = probe(path('multi.mp4')).streams;
    const real = streams.find((stream) => stream.codec_type === 'video' && stream.width === 1280);
    expect(info.streamIndex).toBe(real?.index);
    expect([info.width, info.height]).toEqual([1280, 720]);
    const firstAudio = streams.find((stream) => stream.codec_type === 'audio');
    expect(info.audioIndex).toBe(firstAudio?.index);
  });

  it('refuses a file that is too long, too wide, too fast, cut, garbage or a playlist', async () => {
    expect((await read('long.mp4')).inspection).toEqual({ refusal: 'too-long' });
    expect((await read('wide.mp4')).inspection).toEqual({ refusal: 'too-large' });
    expect((await read('rate.mp4')).inspection).toEqual({ refusal: 'too-large' });
    for (const name of ['cut.mp4', 'garbage.mp4']) {
      expect([name, (await read(name)).inspection]).toEqual([name, { refusal: 'unreadable' }]);
    }
    // The bytes say `ftyp`; the file is a playlist that points at other files and a URL. The demuxer
    // is forced and only plain files can be opened, so nothing is read through it.
    const playlist = await tools.inspect(path('playlist.mp4'), 'mp4');
    expect(playlist).toEqual({ refusal: 'unreadable' });
  });

  it('refuses an MP4 that says it is a WebM, and the other way round', async () => {
    expect(await tools.inspect(path('plain.mp4'), 'webm')).toEqual({ refusal: 'unreadable' });
    ff('-i', path('plain.mp4'), '-t', '1', '-c:v', 'libvpx-vp9', '-an', path('plain.webm'));
    expect(await tools.inspect(path('plain.webm'), 'mp4')).toEqual({ refusal: 'unreadable' });
    expect('info' in (await tools.inspect(path('plain.webm'), 'webm'))).toBe(true);
    expect(demuxerFor('webm')).toBe('matroska,webm');
  });

  // ---- The one fingerprint -------------------------------------------------------------------

  it('gives the same fingerprint whatever the crop: it is of the whole frame', async () => {
    const whole = (await planOf('halves.mp4')).plan;
    const left = (await planOf('halves.mp4', { x: 0, y: 0, w: 0.5, h: 1 })).plan;
    const right = (await planOf('halves.mp4', { x: 0.5, y: 0, w: 0.5, h: 1 })).plan;
    expect(left.hash).toBe(whole.hash);
    expect(right.hash).toBe(whole.hash);
    expect(left.window).not.toEqual(right.window);
    // And it is of the frame at the chosen second, so two clips with other content differ.
    const other = (await planOf('plain.mp4')).plan;
    expect(other.hash).not.toBe(whole.hash);
  });

  it('takes the middle frame of a clip that starts black, and the first second otherwise', async () => {
    const fade = (await planOf('fade.mp4')).plan;
    expect(fade.frameTime).toBeCloseTo(fade.info.duration / 2, 2);
    expect((await planOf('plain.mp4')).plan.frameTime).toBe(1);
  });

  it('takes the fingerprint of HDR after the tone-map, never cropped', async () => {
    const { plan } = await planOf('hdr.mp4');
    const crop = (await planOf('hdr.mp4', { x: 0.1, y: 0.1, w: 0.4, h: 0.8 })).plan;
    expect(crop.hash).toBe(plan.hash);
    expect(plan.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('answers a crop under the minimum with its own word', async () => {
    const { container, info } = await infoOf('plain.mp4');
    const small = await planVideo(tools, {
      path: path('plain.mp4'),
      container,
      info,
      crop: { x: 0, y: 0, w: 0.1, h: 0.1 },
      shape: PROFILE_VIDEO,
    });
    expect(small).toBe('too-small');
  });

  // ---- The transcode -------------------------------------------------------------------------

  it('turns a plain clip into 540x720 H.264 with its sound, faststart, and no tag of ours or anyone’s', async () => {
    const { plan } = await planOf('plain.mp4');
    expect(plan.size).toEqual({ width: 540, height: 720 });
    const out = await convert('plain.mp4', plan);
    const result = probe(out);
    const video = result.streams.find((stream) => stream.codec_type === 'video')!;
    expect(video).toMatchObject({
      codec_name: 'h264',
      profile: 'Main',
      pix_fmt: 'yuv420p',
      width: 540,
      height: 720,
      color_space: 'bt709',
      color_transfer: 'bt709',
      color_primaries: 'bt709',
    });
    const audio = result.streams.filter((stream) => stream.codec_type === 'audio');
    expect(audio).toHaveLength(1);
    expect(audio[0]).toMatchObject({ codec_name: 'aac', channels: 2 });
    expect(Number(result.format.duration)).toBeGreaterThan(2.5);
    // `moov` before `mdat`: it starts playing before it is all there.
    const bytes = await readFile(out);
    expect(bytes.indexOf('moov')).toBeGreaterThan(-1);
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
  });

  it('crops where the window says: the left half is red, the right half is blue', async () => {
    const left = await convert(
      'halves.mp4',
      (await planOf('halves.mp4', { x: 0, y: 0, w: 0.5, h: 1 })).plan,
    );
    const right = await convert(
      'halves.mp4',
      (await planOf('halves.mp4', { x: 0.5, y: 0, w: 0.5, h: 1 })).plan,
    );
    const [r, , b] = await mean(frameOf(left));
    expect(r).toBeGreaterThan(200);
    expect(b).toBeLessThan(60);
    const [r2, , b2] = await mean(frameOf(right));
    expect(b2).toBeGreaterThan(200);
    expect(r2).toBeLessThan(60);
  });

  it('shows a turned file as ffmpeg itself shows it, and crops the frame the person saw', async () => {
    // The oracle: ffmpeg's own auto-rotation of the file.
    const oracle = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        path('rotated.mp4'),
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        '-',
      ],
      { maxBuffer: 1 << 26 },
    ).stdout;
    const meta = await sharp(oracle).metadata();
    expect([meta.width, meta.height]).toEqual([720, 1280]);
    const top = await mean(oracle, { left: 0, top: 0, width: 720, height: 600 });
    const topIsRed = top[0]! > top[2]!;
    // Crop the top part of the display frame and the colour there must be the oracle's.
    const { plan } = await planOf('rotated.mp4', { x: 0, y: 0, w: 1, h: 0.5 });
    expect([plan.window.width, plan.window.height]).toEqual([480, 640]);
    const out = await convert('rotated.mp4', plan);
    const [r, , b] = await mean(frameOf(out));
    expect(topIsRed ? r : b).toBeGreaterThan(200);
    expect(topIsRed ? b : r).toBeLessThan(60);
    // And the file we write carries no turn of its own.
    const video = probe(out).streams.find((stream) => stream.codec_type === 'video')!;
    expect(JSON.stringify(video)).not.toContain('Display Matrix');
  });

  it('makes square pixels before cropping: a 960x720 clip of pixel aspect 4:3 is a 1280x720 picture', async () => {
    const { plan } = await planOf('anamorphic.mp4');
    expect(plan.info.displayWidth).toBe(1280);
    expect(plan.window).toMatchObject({ width: 540, height: 720 });
    const out = await convert('anamorphic.mp4', plan);
    const video = probe(out).streams.find((stream) => stream.codec_type === 'video')!;
    expect([video.width, video.height, video.sample_aspect_ratio ?? '1:1']).toEqual([
      540,
      720,
      '1:1',
    ]);
  });

  it('makes pixels square before it turns the frame: the display size of a turned, wide-pixel file', async () => {
    const { info } = await infoOf('anamorphic-turned.mp4');
    // Stored 960x720 at 4:3 is 1280x720 to look at; turned a quarter it is 720x1280 (the aspect ffmpeg's own
    // auto-rotation gives, 540x960 or 720x1280, is the same 9:16).
    expect([info.displayWidth, info.displayHeight]).toEqual([720, 1280]);
    const { plan } = await planOf('anamorphic-turned.mp4', undefined, FLASH_VIDEO);
    expect(plan.window).toMatchObject({ width: 720, height: 1280 });
    const out = await convert('anamorphic-turned.mp4', plan);
    const video = probe(out).streams.find((stream) => stream.codec_type === 'video')!;
    expect([video.width, video.height, video.sample_aspect_ratio ?? '1:1']).toEqual([
      720,
      1280,
      '1:1',
    ]);
  });

  it('tone-maps HDR after the reduction: SDR BT.709 out, about as bright as ffmpeg’s own tone-map', async () => {
    const { plan } = await planOf('hdr.mp4');
    const out = await convert('hdr.mp4', plan);
    const video = probe(out).streams.find((stream) => stream.codec_type === 'video')!;
    expect(video).toMatchObject({
      pix_fmt: 'yuv420p',
      color_transfer: 'bt709',
      color_primaries: 'bt709',
    });
    // The oracle: the usual tone-map of the whole frame at full size, then the same crop.
    const oracle = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        '0.5',
        '-i',
        path('hdr.mp4'),
        '-frames:v',
        '1',
        '-vf',
        'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=rgb24',
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        '-',
      ],
      { maxBuffer: 1 << 28 },
    ).stdout;
    const ours = await mean(frameOf(out));
    const theirs = await mean(oracle);
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    expect(Math.abs(average(ours) - average(theirs))).toBeLessThan(15);
  }, 120_000);

  it('brings a fast or changing rate to 30 frames a second, and leaves a slower one alone', async () => {
    for (const name of ['vfr.mp4', 'fast.mp4']) {
      const { plan } = await planOf(name);
      const out = await convert(name, plan);
      const video = probe(out).streams.find((stream) => stream.codec_type === 'video')!;
      expect([name, video.r_frame_rate, video.avg_frame_rate]).toEqual([name, '30/1', '30/1']);
    }
    const { plan } = await planOf('silent.mp4');
    const video = probe(await convert('silent.mp4', plan)).streams.find(
      (stream) => stream.codec_type === 'video',
    )!;
    expect(video.r_frame_rate).toBe('30/1');
  });

  it('keeps no sound for a silent clip and exactly one video and one sound for a busy file', async () => {
    const silent = probe(await convert('silent.mp4', (await planOf('silent.mp4')).plan));
    expect(silent.streams.filter((stream) => stream.codec_type === 'audio')).toHaveLength(0);
    const multi = probe(await convert('multi.mp4', (await planOf('multi.mp4')).plan));
    expect(multi.streams.map((stream) => stream.codec_type).toSorted()).toEqual(['audio', 'video']);
  });

  it('writes nothing of the place, the title, the author, the phone or the date', async () => {
    const source = probe(path('tagged.mp4'));
    expect(JSON.stringify(source)).toContain('Secret title');
    expect(JSON.stringify(source)).toContain('Android phone');
    const out = await convert('tagged.mp4', (await planOf('tagged.mp4')).plan);
    const bytes = (await readFile(out)).toString('latin1');
    for (const secret of [
      '40.4168',
      '003.7038',
      'Secret title',
      'A Person',
      'Pixel 9',
      'Android phone',
      'Phone audio',
      '2020-05-05',
      'Lavf',
      'Lavc',
      'x264',
    ]) {
      expect([secret, bytes.includes(secret)]).toEqual([secret, false]);
    }
    const result = probe(out);
    const tags = [
      ...Object.keys(result.format.tags ?? {}),
      ...result.streams.flatMap((stream) =>
        Object.keys((stream.tags as unknown as Record<string, string> | undefined) ?? {}),
      ),
    ];
    for (const tag of tags) {
      expect([
        'major_brand',
        'minor_version',
        'compatible_brands',
        'handler_name',
        'vendor_id',
        'language',
      ]).toContain(tag);
    }
  });

  it('lays a Flash’s layers over every frame in the colours of the photo pipeline', async () => {
    const { plan } = await planOf('halves.mp4', { x: 0, y: 0, w: 0.5, h: 1 }, FLASH_VIDEO);
    expect(plan.size).toMatchObject({ width: 396, height: 704 });
    const out = await convert('halves.mp4', plan, path('layer.png'));
    const frame = frameOf(out, 1);
    const centre = await mean(frame, { left: 160, top: 300, width: 40, height: 40 });
    expect(centre[0]).toBeGreaterThan(225);
    expect(centre[1]).toBeGreaterThan(200);
    expect(centre[2]).toBeLessThan(60);
    // Outside the square the frame is the red left half.
    const corner = await mean(frame, { left: 10, top: 10, width: 40, height: 40 });
    expect(corner[0]).toBeGreaterThan(200);
    expect(corner[2]).toBeLessThan(60);
  });

  it('makes the cover from the same frame and the window, with the layers and the checks of a Flash', async () => {
    const profile = (await planOf('halves.mp4', { x: 0, y: 0, w: 0.5, h: 1 })).plan;
    const cover = await makeVideoCover(tools, profile, {
      path: path('halves.mp4'),
      shape: PROFILE_VIDEO,
      overlay: null,
    });
    expect(cover).not.toBeNull();
    expect([cover!.width, cover!.height]).toEqual([540, 720]);
    const meta = await sharp(cover!.data).metadata();
    expect([meta.format, meta.exif, meta.icc]).toEqual(['webp', undefined, undefined]);
    const [r, , b] = await mean(await sharp(cover!.data).png().toBuffer());
    expect(r).toBeGreaterThan(200);
    expect(b).toBeLessThan(60);
    const flash = (await planOf('halves.mp4', { x: 0, y: 0, w: 0.5, h: 1 }, FLASH_VIDEO)).plan;
    const layer = await readFile(path('layer.png'));
    const withLayer = await makeVideoCover(tools, flash, {
      path: path('halves.mp4'),
      shape: FLASH_VIDEO,
      overlay: layer,
    });
    expect([withLayer!.width, withLayer!.height]).toEqual([396, 704]);
    expect(withLayer!.checkHashes.length).toBeGreaterThan(0);
    await expect(
      makeVideoCover(tools, flash, {
        path: path('halves.mp4'),
        shape: FLASH_VIDEO,
        overlay: Buffer.from('not a png'),
      }),
    ).rejects.toMatchObject({ response: { code: 'OVERLAY_INVALID' } });
  });

  // ---- Limits of time and of the queue -------------------------------------------------------

  it('stops a transcode at its timeout and at an abort, and says it did not finish', async () => {
    const { plan } = await planOf('hdr.mp4');
    const input = {
      path: path('hdr.mp4'),
      container: plan.container,
      info: plan.info,
      window: plan.window,
      size: plan.size,
      overlayPath: null,
    };
    const started = Date.now();
    expect((await tools.transcode({ ...input, output: path('late.mp4') }, undefined, 50)).ok).toBe(
      false,
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    const controller = new AbortController();
    controller.abort();
    expect(
      (await tools.transcode({ ...input, output: path('aborted.mp4') }, controller.signal)).ok,
    ).toBe(false);
  });

  it('checks what came out: a file that is not what was meant is refused', async () => {
    const { plan } = await planOf('plain.mp4');
    const out = await convert('plain.mp4', plan);
    const expected = { width: 540, height: 720, sourceDuration: 3, hasAudio: true };
    expect(await tools.verify(out, expected)).toBeNull();
    expect(await tools.verify(out, { ...expected, width: 720 })).toBe('size');
    expect(await tools.verify(out, { ...expected, hasAudio: false })).toBe('audio');
    expect(await tools.verify(out, { ...expected, sourceDuration: 30 })).toBe('length');
    // The source, as it is, has tags, another size and a sound we did not re-encode.
    expect(await tools.verify(path('tagged.mp4'), { ...expected, width: 1280, height: 720 })).toBe(
      'tags',
    );
    expect(await tools.verify(path('cut.mp4'), expected)).toBe('unreadable output');
  });

  it('gives the probe and the frame a small queue of their own: two at once, a wait of 30 to 60 s', async () => {
    const queue = new VideoTools().work;
    const hold: (() => void)[] = [];
    const jobs = Array.from({ length: PROBE_CONCURRENCY + 1 }, () =>
      queue.run(() => new Promise<void>((resolve) => hold.push(resolve))),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(queue.load).toEqual({ running: PROBE_CONCURRENCY, waiting: 1 });
    expect(PROBE_WAIT_MS).toBeGreaterThanOrEqual(30_000);
    expect(PROBE_WAIT_MS).toBeLessThanOrEqual(60_000);
    expect(new VideoQueueBusyException().getResponse()).toMatchObject({ code: 'VIDEO_QUEUE_BUSY' });
    expect(new VideoQueueBusyException().getStatus()).toBe(503);
    while (hold.length > 0 || queue.load.waiting > 0) {
      hold.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await Promise.all(jobs);
  });
});
