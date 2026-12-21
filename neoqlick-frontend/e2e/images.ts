import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

/** CRC-32 of a PNG chunk (type + data). */
function crc32(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * A real PNG for upload tests, different for each `seed` (stripes and a gradient), so the
 * perceptual hashes of two people's photos never collide.
 */
export function testPng(seed: number, width = 640, height = 800): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const stripe = Math.floor((x + y * (seed % 3)) / (20 + seed * 7)) % 2;
      row[1 + x * 3] = (x * 255) / width;
      row[2 + x * 3] = stripe ? 40 + seed * 50 : 220;
      row[3 + x * 3] = (y * 255) / height;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A real PNG that no other picture of any run looks like: a coarse random grid of grey blocks (12
 * by 16, a level each), so the 9 by 8 difference hash the API keeps is different every time. For a
 * test that blocks a picture for good, which `testPng` cannot do: from a seed of about 470 on its
 * stripes are wider than the picture and every seed gives the same plain image.
 */
export function uniquePng(width = 720, height = 1280): Buffer {
  const columns = 12;
  const rows = 16;
  const levels = randomBytes(columns * rows);
  const lines: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const level =
        levels[Math.floor((y * rows) / height) * columns + Math.floor((x * columns) / width)]!;
      row[1 + x * 3] = level;
      row[2 + x * 3] = level;
      row[3 + x * 3] = level;
    }
    lines.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(lines))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
