import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { smoothJpeg } from '../../../test/flash-fixtures.js';
import {
  FLASH_FILTERS,
  parseFilter,
  renderFiltered,
  type FlashFilter,
} from './swipe-flash-filter.js';
import { dHash, hashDistance } from './swipe-image.js';

const WIDTH = 90;
const HEIGHT = 160;

async function frame(): Promise<Buffer> {
  return sharp(await smoothJpeg(3, WIDTH, HEIGHT))
    .removeAlpha()
    .raw()
    .toBuffer();
}

const filtered = async (raw: Buffer, filter: FlashFilter) => {
  const out = await renderFiltered(
    sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }),
    filter,
  );
  return { data: out.data, info: { channels: 3 } };
};

const mean = (data: Buffer, channel: number, channels: number) => {
  let sum = 0;
  let n = 0;
  for (let i = channel; i < data.length; i += channels) {
    sum += data[i] as number;
    n += 1;
  }
  return sum / n;
};

const spread = (data: Buffer, channels: number) => {
  const grey: number[] = [];
  for (let i = 0; i < data.length; i += channels) {
    grey.push(((data[i] as number) + (data[i + 1] as number) + (data[i + 2] as number)) / 3);
  }
  const avg = grey.reduce((a, b) => a + b, 0) / grey.length;
  return Math.sqrt(grey.reduce((a, b) => a + (b - avg) ** 2, 0) / grey.length);
};

const saturation = (data: Buffer, channels: number) => {
  let total = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += channels) {
    const values = [data[i] as number, data[i + 1] as number, data[i + 2] as number];
    total += Math.max(...values) - Math.min(...values);
    n += 1;
  }
  return total / n;
};

describe('Flash filters', () => {
  it('parses the seven and refuses the rest', () => {
    expect(parseFilter(undefined)).toBe('NONE');
    expect(parseFilter('')).toBe('NONE');
    for (const name of FLASH_FILTERS) expect(parseFilter(name)).toBe(name);
    for (const bad of ['warm', 'SEPIA', 7, ['WARM'], null]) {
      expect(() => parseFilter(bad)).toThrow('Unknown filter');
    }
  });

  it('every filter but NONE changes the pixels', async () => {
    const raw = await frame();
    for (const name of FLASH_FILTERS.filter((one) => one !== 'NONE')) {
      const out = await filtered(raw, name);
      expect({ name, same: Buffer.compare(out.data, raw) === 0 }).toEqual({ name, same: false });
    }
  });

  it('MONO and NOIR have equal red, green and blue', async () => {
    const raw = await frame();
    for (const name of ['MONO', 'NOIR'] as const) {
      const { data, info } = await filtered(raw, name);
      for (let i = 0; i < data.length; i += info.channels) {
        expect(data[i]).toBe(data[i + 1]);
        expect(data[i]).toBe(data[i + 2]);
      }
    }
  });

  it('WARM leans red, COOL leans blue, against the unfiltered picture', async () => {
    const raw = await frame();
    const none = await filtered(raw, 'NONE');
    const warm = await filtered(raw, 'WARM');
    const cool = await filtered(raw, 'COOL');
    const lean = (out: typeof none) =>
      mean(out.data, 0, out.info.channels) - mean(out.data, 2, out.info.channels);
    expect(lean(warm)).toBeGreaterThan(lean(none));
    expect(lean(none)).toBeGreaterThan(lean(cool));
  });

  it('FADE has less contrast and VIVID more colour', async () => {
    const raw = await frame();
    const none = await filtered(raw, 'NONE');
    const fade = await filtered(raw, 'FADE');
    const vivid = await filtered(raw, 'VIVID');
    expect(spread(fade.data, fade.info.channels)).toBeLessThan(
      spread(none.data, none.info.channels),
    );
    expect(saturation(vivid.data, vivid.info.channels)).toBeGreaterThan(
      saturation(none.data, none.info.channels),
    );
  });

  it('keeps the picture recognisable: within 6 bits of the unfiltered hash', async () => {
    const jpeg = await smoothJpeg(5, 360, 640);
    const raw = await sharp(jpeg).removeAlpha().raw().toBuffer();
    const base = await dHash(jpeg);
    for (const name of FLASH_FILTERS) {
      const done = await renderFiltered(
        sharp(raw, { raw: { width: 360, height: 640, channels: 3 } }),
        name,
      );
      const out = await sharp(done.data, { raw: { width: 360, height: 640, channels: 3 } })
        .jpeg()
        .toBuffer();
      const distance = hashDistance(base, await dHash(out));
      expect({ name, distance }).toEqual({ name, distance: Math.min(distance, 6) });
    }
  });
});
