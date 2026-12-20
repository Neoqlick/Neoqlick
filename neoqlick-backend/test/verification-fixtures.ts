import sharp from 'sharp';

/**
 * A photo that looks like nothing else: seeded noise, so its fingerprint has plenty of set bits and
 * two seeds are far apart (a plain colour would have the all-zero fingerprint of every plain image).
 */
/** Each test process draws its own offset, so photos left by an earlier run never collide with these. */
const RUN_OFFSET = Math.floor(Math.random() * 1_000_000);

export async function patternedPhoto(seed: number, side = 96): Promise<Buffer> {
  let state = ((seed + RUN_OFFSET) * 2654435761) >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  const cells = 12;
  const grid = Array.from({ length: cells * cells }, () => [
    next() & 0xff,
    next() & 0xff,
    next() & 0xff,
  ]);
  const pixels = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const cell = grid[Math.floor((y * cells) / side) * cells + Math.floor((x * cells) / side)]!;
      const i = (y * side + x) * 3;
      pixels[i] = cell[0]!;
      pixels[i + 1] = cell[1]!;
      pixels[i + 2] = cell[2]!;
    }
  }
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } })
    .jpeg()
    .toBuffer();
}
