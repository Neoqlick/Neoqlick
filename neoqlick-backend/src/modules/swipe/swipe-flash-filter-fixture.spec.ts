import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { FLASH_FILTERS, renderFiltered, type FlashFilter } from './swipe-flash-filter.js';

/**
 * The fixture the website's per-pixel preview test reads: a small deterministic input and what the
 * server's `renderFiltered` makes of it for every filter, called as `composeFlash` calls it.
 * Regenerate it after changing a recipe with
 * `FLASH_FILTER_FIXTURE=write npx vitest run src/modules/swipe/swipe-flash-filter-fixture.spec.ts`.
 * Without that variable the spec only checks the committed file is still what the server makes.
 */
const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../neoqlick-frontend/src/lib/flash-filter-fixture.json',
);
const SIZE = 16;

interface Fixture {
  width: number;
  height: number;
  /** Interleaved R, G, B, row by row. */
  input: number[];
  /** The same layout, per filter. */
  outputs: Record<FlashFilter, number[]>;
}

function input(): Buffer {
  const data = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const i = (y * SIZE + x) * 3;
      data[i] = x * 17;
      data[i + 1] = y * 17;
      data[i + 2] = ((x + y) * 8 + (x % 3) * 40) % 256;
    }
  }
  return data;
}

async function build(): Promise<Fixture> {
  const raw = input();
  const outputs = {} as Record<FlashFilter, number[]>;
  for (const filter of FLASH_FILTERS) {
    const out = await renderFiltered(
      sharp(raw, { raw: { width: SIZE, height: SIZE, channels: 3 } }),
      filter,
    );
    outputs[filter] = [...out.data];
  }
  return { width: SIZE, height: SIZE, input: [...raw], outputs };
}

describe('the filter fixture for the website', () => {
  it('is the committed file (set FLASH_FILTER_FIXTURE=write to regenerate it)', async () => {
    const fresh = await build();
    if (process.env.FLASH_FILTER_FIXTURE === 'write') {
      writeFileSync(FIXTURE_PATH, `${JSON.stringify(fresh)}\n`);
    }
    expect(existsSync(FIXTURE_PATH)).toBe(true);
    const committed = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Fixture;
    expect(committed.input).toEqual(fresh.input);
    for (const filter of FLASH_FILTERS) {
      const a = committed.outputs[filter];
      const b = fresh.outputs[filter];
      expect(a.length).toBe(b.length);
      // One level of slack for another build of libvips; a changed recipe moves far more.
      const worst = Math.max(...a.map((v, i) => Math.abs(v - (b[i] as number))));
      expect({ filter, tooFar: worst > 1 }).toEqual({ filter, tooFar: false });
    }
  });
});
