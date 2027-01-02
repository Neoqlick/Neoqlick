import { describe, expect, it } from 'vitest';
import {
  checkOutput,
  checkSource,
  demuxerFor,
  inputOptions,
  parseVideoInfo,
  probeArgs,
  rational,
  type VideoInfo,
} from './video-info.js';

/** The JSON of `ffprobe` for a made-up file. */
function probed(video: object = {}, extra: object[] = [], format: object = {}): string {
  return JSON.stringify({
    streams: [
      {
        index: 0,
        codec_type: 'video',
        width: 1920,
        height: 1080,
        r_frame_rate: '30/1',
        avg_frame_rate: '30/1',
        ...video,
      },
      ...extra,
    ],
    format: { duration: '12.5', ...format },
  });
}

const audio = { index: 1, codec_type: 'audio' };

describe('parseVideoInfo', () => {
  it('reads the size, the length, the rate and the sound', () => {
    expect(parseVideoInfo(probed({}, [audio]))).toMatchObject({
      streamIndex: 0,
      audioIndex: 1,
      width: 1920,
      height: 1080,
      displayWidth: 1920,
      displayHeight: 1080,
      rotation: 0,
      sar: 1,
      fps: 30,
      variableRate: false,
      hdr: false,
      duration: 12.5,
      durationSeconds: 13,
      hasAudio: true,
    });
  });

  it('skips an attached picture and maps the stream it chose, not "the first"', () => {
    const json = JSON.stringify({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          width: 500,
          height: 500,
          disposition: { attached_pic: 1 },
        },
        { index: 1, codec_type: 'audio' },
        {
          index: 2,
          codec_type: 'video',
          width: 1280,
          height: 720,
          r_frame_rate: '25/1',
          avg_frame_rate: '25/1',
        },
        { index: 3, codec_type: 'video', width: 640, height: 360 },
        { index: 4, codec_type: 'audio' },
      ],
      format: { duration: '3' },
    });
    expect(parseVideoInfo(json)).toMatchObject({ streamIndex: 2, audioIndex: 1, width: 1280 });
    expect(
      parseVideoInfo(
        JSON.stringify({
          streams: [
            {
              index: 0,
              codec_type: 'video',
              width: 9,
              height: 9,
              disposition: { attached_pic: 1 },
            },
          ],
          format: { duration: '3' },
        }),
      ),
    ).toBeNull();
  });

  it('swaps the sides for a quarter turn, from the display matrix or the old rotate tag', () => {
    const matrix = probed({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
    });
    expect(parseVideoInfo(matrix)).toMatchObject({
      rotation: 90,
      displayWidth: 1080,
      displayHeight: 1920,
    });
    const other = probed({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }] });
    expect(parseVideoInfo(other)).toMatchObject({ rotation: 270, displayWidth: 1080 });
    expect(parseVideoInfo(probed({ tags: { rotate: '90' } }))).toMatchObject({
      rotation: 90,
      displayWidth: 1080,
    });
    const upside = probed({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 180 }],
    });
    expect(parseVideoInfo(upside)).toMatchObject({ rotation: 180, displayWidth: 1920 });
  });

  it('makes pixels square: the pixel aspect widens the frame before it is turned', () => {
    expect(
      parseVideoInfo(probed({ width: 960, height: 720, sample_aspect_ratio: '4:3' })),
    ).toMatchObject({
      displayWidth: 1280,
      displayHeight: 720,
      sar: 4 / 3,
    });
    const turned = probed({
      width: 960,
      height: 720,
      sample_aspect_ratio: '4:3',
      tags: { rotate: '90' },
    });
    expect(parseVideoInfo(turned)).toMatchObject({ displayWidth: 720, displayHeight: 1280 });
    // `0:1` and nonsense mean square pixels.
    for (const sar of ['0:1', 'N/A', '1:0', '500:1']) {
      expect(parseVideoInfo(probed({ sample_aspect_ratio: sar }))?.sar).toBe(1);
    }
  });

  it('knows HDR by its transfer, a changing rate by its two rates, and the matrix it names', () => {
    expect(parseVideoInfo(probed({ color_transfer: 'arib-std-b67' }))?.hdr).toBe(true);
    expect(parseVideoInfo(probed({ color_transfer: 'smpte2084' }))?.hdr).toBe(true);
    expect(parseVideoInfo(probed({ color_transfer: 'bt709' }))?.hdr).toBe(false);
    const changing = parseVideoInfo(probed({ r_frame_rate: '60/1', avg_frame_rate: '24000/1001' }));
    expect(changing).toMatchObject({ variableRate: true, fps: 60 });
    expect(
      parseVideoInfo(probed({ r_frame_rate: '30000/1001', avg_frame_rate: '2997/100' })),
    ).toMatchObject({
      variableRate: false,
    });
    expect(parseVideoInfo(probed({ color_space: 'bt709' }))?.colorSpace).toBe('bt709');
    expect(parseVideoInfo(probed({ color_space: 'unknown' }))?.colorSpace).toBeNull();
  });

  it('gives up on anything that is not a video with a size and a length', () => {
    expect(parseVideoInfo('not json')).toBeNull();
    expect(parseVideoInfo('null')).toBeNull();
    expect(
      parseVideoInfo(JSON.stringify({ streams: [audio], format: { duration: '3' } })),
    ).toBeNull();
    expect(parseVideoInfo(probed({}, [], { duration: 'N/A' }))).toBeNull();
    expect(parseVideoInfo(probed({}, [], { duration: '0' }))).toBeNull();
    expect(parseVideoInfo(probed({ width: 0 }))).toBeNull();
  });

  it('reads rationals', () => {
    expect(rational('30000/1001')).toBeCloseTo(29.97, 2);
    expect(rational('25')).toBe(25);
    expect([rational('0/0'), rational(undefined), rational('x/y')]).toEqual([0, 0, 0]);
  });
});

describe('checkSource', () => {
  const base = parseVideoInfo(probed({}, [audio]))!;
  const changed = (change: Partial<VideoInfo>): VideoInfo => ({ ...base, ...change });

  it('lets a phone clip through, at the edges of every limit', () => {
    expect(checkSource(base)).toBeNull();
    expect(checkSource(changed({ duration: 60.5 }))).toBeNull();
    expect(
      checkSource(changed({ width: 4096, displayWidth: 4096, height: 2304, displayHeight: 2304 })),
    ).toBeNull();
    expect(checkSource(changed({ fps: 120 }))).toBeNull();
  });

  it('says why, when a limit is passed', () => {
    expect(checkSource(changed({ duration: 60.6 }))).toBe('too-long');
    expect(checkSource(changed({ width: 4097, displayWidth: 4097 }))).toBe('too-large');
    expect(checkSource(changed({ height: 4097, displayHeight: 100 }))).toBe('too-large');
    // Under each side's limit but over the pixels'.
    expect(
      checkSource(changed({ width: 4096, height: 2305, displayWidth: 4096, displayHeight: 2305 })),
    ).toBe('too-large');
    // A frame that is small as stored and large when the pixels are made square.
    expect(
      checkSource(changed({ width: 2000, height: 1000, displayWidth: 5000, displayHeight: 1000 })),
    ).toBe('too-large');
    expect(checkSource(changed({ fps: 120.5 }))).toBe('too-large');
    expect(checkSource(changed({ fps: 0 }))).toBe('unreadable');
  });
});

describe('what goes before the input', () => {
  it('forces the demuxer the bytes named and lets nothing but a plain file be opened', () => {
    expect(demuxerFor('mp4')).toBe('mov,mp4,m4a,3gp,3g2,mj2');
    expect(demuxerFor('mov')).toBe('mov,mp4,m4a,3gp,3g2,mj2');
    expect(demuxerFor('webm')).toBe('matroska,webm');
    expect(inputOptions('webm')).toEqual(['-protocol_whitelist', 'file', '-f', 'matroska,webm']);
    const args = probeArgs('mp4', '/x/y');
    expect(args.indexOf('-protocol_whitelist')).toBeLessThan(args.indexOf('/x/y'));
    expect(args.at(-1)).toBe('/x/y');
    expect(args.join(' ')).not.toContain('enable_drefs');
  });
});

describe('checkOutput', () => {
  const good = {
    streams: [
      {
        codec_type: 'video',
        codec_name: 'h264',
        pix_fmt: 'yuv420p',
        width: 540,
        height: 720,
        tags: { handler_name: 'VideoHandler', language: 'und' },
      },
      { codec_type: 'audio', tags: { language: 'und', handler_name: 'SoundHandler' } },
    ],
    format: {
      duration: '12.4',
      tags: { major_brand: 'isom', minor_version: '512', compatible_brands: 'isom' },
    },
  };
  const want = { width: 540, height: 720, sourceDuration: 12.5, hasAudio: true };
  const check = (change: (copy: typeof good) => void, expected = want) => {
    const copy = structuredClone(good);
    change(copy);
    return checkOutput(JSON.stringify(copy), expected);
  };

  it('accepts what we meant', () => {
    expect(check(() => undefined)).toBeNull();
  });

  it('refuses each thing that is not', () => {
    expect(checkOutput('nope', want)).toBe('unreadable output');
    expect(check((c) => c.streams.push({ codec_type: 'video' } as never))).toBe('streams');
    expect(check((c) => c.streams.push({ codec_type: 'audio' } as never))).toBe('streams');
    expect(check((c) => c.streams.push({ codec_type: 'data' } as never))).toBe('streams');
    expect(check((c) => (c.streams[0]!.codec_name = 'hevc'))).toBe('codec');
    expect(check((c) => (c.streams[0]!.pix_fmt = 'yuv444p'))).toBe('codec');
    expect(check(() => undefined, { ...want, width: 720 })).toBe('size');
    expect(check(() => undefined, { ...want, hasAudio: false })).toBe('audio');
    expect(
      check(
        (c) =>
          ((c.streams[0] as object as { side_data_list: object[] }).side_data_list = [
            { side_data_type: 'Display Matrix', rotation: 90 },
          ]),
      ),
    ).toBe('rotation');
    expect(check((c) => (c.format.duration = '61'))).toBe('duration');
    expect(check((c) => (c.format.duration = '0'))).toBe('duration');
  });

  it('keeps the length within a second or 3 % of the source, and cuts a long source at 60', () => {
    expect(check((c) => (c.format.duration = '11.6'), want)).toBeNull();
    expect(check((c) => (c.format.duration = '11.4'), want)).toBe('length');
    expect(check((c) => (c.format.duration = '59'), { ...want, sourceDuration: 90 })).toBeNull();
    expect(check((c) => (c.format.duration = '30'), { ...want, sourceDuration: 90 })).toBe(
      'length',
    );
    // 3 % of a long one is more than a second.
    expect(check((c) => (c.format.duration = '58.5'), { ...want, sourceDuration: 60 })).toBeNull();
    expect(check((c) => (c.format.duration = '57.5'), { ...want, sourceDuration: 60 })).toBe(
      'length',
    );
  });

  it('allows the muxer’s fixed tags and nothing else, in the container or in any stream', () => {
    expect(check((c) => ((c.format.tags as Record<string, string>).title = 'x'))).toBe('tags');
    expect(check((c) => ((c.streams[0]!.tags as Record<string, string>).encoder = 'Lavc'))).toBe(
      'tags',
    );
    expect(
      check((c) => ((c.streams[1]!.tags as Record<string, string>).creation_time = '2020')),
    ).toBe('tags');
    expect(check((c) => ((c.format.tags as Record<string, string>).location = '+40.4-3.7/'))).toBe(
      'tags',
    );
    expect(check((c) => ((c.format.tags as Record<string, string>).vendor_id = '[0]'))).toBeNull();
  });
});
