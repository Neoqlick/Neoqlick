import { describe, expect, it } from 'vitest';
import {
  frameArgs,
  needsRateCap,
  outputSize,
  sourceMatrix,
  transcodeArgs,
  uprightFilters,
} from './video-filters.js';
import type { VideoInfo } from './video-info.js';

const info: VideoInfo = {
  streamIndex: 2,
  audioIndex: 3,
  width: 3840,
  height: 2160,
  displayWidth: 3840,
  displayHeight: 2160,
  rotation: 0,
  sar: 1,
  fps: 60,
  variableRate: false,
  hdr: true,
  colorSpace: 'bt2020nc',
  duration: 30,
  durationSeconds: 30,
  hasAudio: true,
  formatTags: {},
};
const window = { left: 1110, top: 0, width: 1620, height: 2160 };
const size = { width: 720, height: 960 };
const args = (extra: Partial<VideoInfo> = {}, overlayPath: string | null = null) =>
  transcodeArgs({
    container: 'mp4',
    info: { ...info, ...extra },
    window,
    size,
    overlayPath,
    source: '/in/x',
    output: '/out/y.mp4',
  });
const after = (list: string[], flag: string): string => list[list.indexOf(flag) + 1]!;
const chain = (list: string[]) => after(list, '-vf').split(',');

describe('the transcode arguments', () => {
  it('orders the chain: square pixels, crop, scale, rate, then the tone-map, and the conversion last', () => {
    const steps = chain(args());
    const at = (start: string) => steps.findIndex((step) => step.startsWith(start));
    expect(at('setsar')).toBeLessThan(at('crop='));
    expect(at('crop=')).toBeLessThan(at('scale=720:960'));
    expect(at('scale=720:960')).toBeLessThan(at('fps=30'));
    // The tone-map works on the reduced frames: after the scale, the rate and the crop.
    expect(at('fps=30')).toBeLessThan(at('zscale=t=linear'));
    expect(at('zscale=t=linear')).toBeLessThan(at('tonemap'));
    expect(at('tonemap')).toBeLessThan(at('scale=in_color_matrix'));
    expect(steps.at(-1)).toBe('format=yuv420p');
  });

  it('leaves out what a file does not need: no tone-map for SDR, no rate cap at 30 or below', () => {
    const steps = chain(args({ hdr: false, fps: 30 }));
    expect(steps.some((step) => step.startsWith('zscale') || step.startsWith('tonemap'))).toBe(
      false,
    );
    expect(steps).not.toContain('fps=30');
    expect(chain(args({ hdr: false, fps: 25, variableRate: true }))).toContain('fps=30');
    expect(chain(args({ hdr: false, fps: 59.94 }))).toContain('fps=30');
    expect(needsRateCap({ fps: 30.4, variableRate: false })).toBe(false);
  });

  it('skips the scale when the window is already the size, and squares pixels and turns by its own filters', () => {
    const exact = transcodeArgs({
      container: 'mp4',
      info: { ...info, hdr: false },
      window: { left: 0, top: 0, width: 540, height: 720 },
      size: { width: 540, height: 720 },
      overlayPath: null,
      source: '/in/x',
      output: '/out/y.mp4',
    });
    expect(chain(exact).some((step) => step.startsWith('scale=540'))).toBe(false);
    expect(uprightFilters({ ...info, sar: 4 / 3, width: 960, height: 720, rotation: 90 })).toEqual([
      'scale=1280:720',
      'setsar=1',
      'transpose=clock',
    ]);
    expect(uprightFilters({ ...info, rotation: 270 })).toEqual(['setsar=1', 'transpose=cclock']);
    expect(uprightFilters({ ...info, rotation: 180 })).toEqual(['setsar=1', 'hflip', 'vflip']);
  });

  it('puts the threads before the input as well, and on the filters and the encoder', () => {
    const list = args();
    const input = list.indexOf('-i');
    expect(list.slice(0, input)).toContain('-threads');
    expect(after(list.slice(0, input), '-threads')).toBe('2');
    expect(after(list, '-filter_threads')).toBe('2');
    expect(list.indexOf('-threads', input)).toBeGreaterThan(input);
    const layered = args({}, '/in/layer.png');
    expect(after(layered, '-filter_complex_threads')).toBe('2');
  });

  it('opens only a plain file, as the container the bytes named, and never a reference inside it', () => {
    const list = args();
    expect(list.indexOf('-protocol_whitelist')).toBeLessThan(list.indexOf('-i'));
    expect(after(list, '-protocol_whitelist')).toBe('file');
    expect(after(list, '-f')).toBe('mov,mp4,m4a,3gp,3g2,mj2');
    expect(list).not.toContain('-enable_drefs');
    expect(list).toContain('-noautorotate');
    expect(after(list, '-display_rotation:2')).toBe('0');
  });

  it('maps one video and at most one sound, by the indexes that were probed', () => {
    const list = args();
    expect(list.filter((value) => value === '-map')).toHaveLength(2);
    expect(list).toContain('0:2');
    expect(list).toContain('0:3');
    const silent = args({ audioIndex: null, hasAudio: false });
    expect(silent).not.toContain('-c:a');
    expect(silent.filter((value) => value === '-map')).toHaveLength(1);
    expect(silent).not.toContain('0:3');
  });

  it('writes what the spec says and strips everything of the person', () => {
    const list = args();
    expect(after(list, '-t')).toBe('60');
    expect(after(list, '-fs')).toBe('30000000');
    expect(after(list, '-c:v')).toBe('libx264');
    expect(after(list, '-crf')).toBe('26');
    expect(after(list, '-maxrate')).toBe('3M');
    expect(after(list, '-bufsize')).toBe('6M');
    expect(after(list, '-profile:v')).toBe('main');
    expect(after(list, '-b:a')).toBe('96k');
    expect(after(list, '-ac')).toBe('2');
    expect(after(list, '-movflags')).toBe('+faststart');
    expect(list).toEqual(expect.arrayContaining(['-sn', '-dn']));
    for (const [flag, value] of [
      ['-map_metadata', '-1'],
      ['-map_metadata:s:v', '-1'],
      ['-map_metadata:s:a', '-1'],
      ['-map_chapters', '-1'],
      ['-fflags', '+bitexact'],
      ['-flags:v', '+bitexact'],
      ['-flags:a', '+bitexact'],
      ['-metadata:s:v', 'encoder='],
      ['-metadata:s:a', 'encoder='],
      ['-bsf:v', 'filter_units=remove_types=6'],
    ] as const) {
      expect([flag, after(list, flag)]).toEqual([flag, value]);
    }
    expect(list.at(-1)).toBe('/out/y.mp4');
  });

  it('lays the layers over the frame in RGB, with the output tagged BT.709 limited range', () => {
    const list = args({}, '/in/layer.png');
    const graph = after(list, '-filter_complex');
    expect(graph).toContain('[2:v]'.replace('2', '1'));
    expect(graph).toMatch(/\[0:2\].*crop=.*format=gbrp\[base\]/);
    expect(graph).toContain('overlay=format=gbrp');
    expect(graph).toMatch(/out_color_matrix=bt709:out_range=tv,setparams=.*format=yuv420p\[out\]$/);
    expect(list).toContain('[out]');
    expect(
      list.slice(0, list.indexOf('-filter_complex')).filter((value) => value === '-i'),
    ).toHaveLength(2);
  });
});

describe('the frame arguments', () => {
  it('takes the whole frame reduced, with no crop, for the fingerprint', () => {
    const list = frameArgs({ container: 'mp4', info, at: 1, source: '/in/x', reduceTo: 720 });
    const steps = after(list, '-vf');
    expect(steps).not.toContain('crop=');
    expect(steps.indexOf("scale='min(720,iw)'")).toBeGreaterThan(-1);
    expect(steps.indexOf("scale='min(720,iw)'")).toBeLessThan(steps.indexOf('zscale=t=linear'));
    expect(after(list, '-ss')).toBe('1.000');
    expect(list.indexOf('-ss')).toBeLessThan(list.indexOf('-i'));
    expect(list).toEqual(expect.arrayContaining(['-frames:v', '1', 'image2pipe', '-']));
    expect(after(list, '-threads')).toBe('2');
    expect(after(list, '-filter_threads')).toBe('2');
  });

  it('crops and scales to the cover’s size, before the tone-map', () => {
    const list = frameArgs({
      container: 'webm',
      info,
      at: 2.5,
      source: '/in/x',
      crop: { window, size },
    });
    const steps = after(list, '-vf');
    expect(steps.indexOf('crop=1620:2160:1110:0')).toBeLessThan(steps.indexOf('scale=720:960'));
    expect(steps.indexOf('scale=720:960')).toBeLessThan(steps.indexOf('zscale=t=linear'));
    expect(after(list, '-f')).toBe('matroska,webm');
  });
});

describe('the helpers', () => {
  it('picks the matrix the file names, or the one its size implies', () => {
    expect(sourceMatrix({ colorSpace: 'bt709', hdr: false, height: 480 })).toBe('bt709');
    expect(sourceMatrix({ colorSpace: 'smpte170m', hdr: false, height: 1080 })).toBe('bt601');
    expect(sourceMatrix({ colorSpace: 'bt2020nc', hdr: true, height: 2160 })).toBe('bt709');
    expect(sourceMatrix({ colorSpace: 'bt2020nc', hdr: false, height: 2160 })).toBe('bt2020');
    expect(sourceMatrix({ colorSpace: null, hdr: false, height: 720 })).toBe('bt709');
    expect(sourceMatrix({ colorSpace: null, hdr: false, height: 576 })).toBe('bt601');
  });

  it('never enlarges, and makes a fresh size of an unscaled window', () => {
    const wide = { left: 3, top: 4, width: 540, height: 720 };
    const out = outputSize(wide, 720, 960);
    expect(out).toEqual({ width: 540, height: 720 });
    expect(out).not.toHaveProperty('left');
    expect(outputSize({ width: 1620, height: 2160 }, 720, 960)).toEqual({
      width: 720,
      height: 960,
    });
  });
});
