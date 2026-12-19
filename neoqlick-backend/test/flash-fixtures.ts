import { deflateSync } from 'node:zlib';
import sharp from 'sharp';

/** Pictures and overlays built in code, so no test reads a file from the machine. */

/** A smooth picture of its own (`seed`), as a JPEG. */
export async function smoothJpeg(seed: number, width = 900, height = 1600): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      pixels[i] = 128 + 120 * Math.sin((x / width) * (9 + seed) + (y / height) * 5);
      pixels[i + 1] = 128 + 120 * Math.cos((y / height) * (13 + seed) - (x / width) * 3);
      pixels[i + 2] = 128 + 120 * Math.sin((x / width) * 7 * (y / height) * (11 + seed));
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export type Rgba = [number, number, number, number];

/** A transparent RGBA canvas. */
export const canvas = (width: number, height: number): Buffer => Buffer.alloc(width * height * 4);

/** Fills a rectangle (inclusive of `x0`/`y0`, exclusive of `x1`/`y1`). */
export function fill(
  data: Buffer,
  width: number,
  [x0, y0, x1, y1]: [number, number, number, number],
  color: Rgba,
): void {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) data.set(color, (y * width + x) * 4);
  }
}

/** The PNG of an RGBA canvas. */
export const png = (data: Buffer, width: number, height: number): Promise<Buffer> =>
  sharp(data, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();

/** A 1080x1920 overlay with the given rectangles, as a PNG. */
export async function overlayOf(
  rects: { at: [number, number, number, number]; color?: Rgba }[],
  width = 1080,
  height = 1920,
): Promise<Buffer> {
  const data = canvas(width, height);
  for (const rect of rects) fill(data, width, rect.at, rect.color ?? [255, 255, 255, 255]);
  return png(data, width, height);
}

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes: Buffer): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** One PNG chunk. */
export function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** `png` with one more chunk placed before its `IEND`. */
export function withChunk(file: Buffer, type: string, body: Buffer): Buffer {
  const end = file.length - 12;
  return Buffer.concat([file.subarray(0, end), chunk(type, body), file.subarray(end)]);
}

/** The signature and a header that says `width` x `height`, 8-bit RGBA, and nothing else. */
export function headerOnly(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(8))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A `zTXt` chunk whose small body inflates to `size` bytes. */
export const bombChunk = (size: number): Buffer =>
  Buffer.concat([Buffer.from('k\0\0', 'latin1'), deflateSync(Buffer.alloc(size))]);
