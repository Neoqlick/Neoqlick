import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { dHash, hashDistance, processPhoto, snapCrop, type ProcessedPhoto } from './swipe-image.js';
import { photoUploadFieldsSchema, uploadFieldsSchema } from './swipe.schemas.js';

async function usable(...args: Parameters<typeof processPhoto>): Promise<ProcessedPhoto> {
  const photo = await processPhoto(...args);
  if (typeof photo !== 'object') throw new Error(`not usable: ${String(photo)}`);
  return photo;
}

const ratio = (rect: { width: number; height: number }) => rect.width * 4 - rect.height * 3;

describe('snapCrop', () => {
  it('takes the largest centred 3:4 rectangle without a crop (wide image)', () => {
    expect(snapCrop(2000, 1000)).toEqual({ left: 625, top: 0, width: 750, height: 1000 });
  });

  it('takes the largest centred 3:4 rectangle without a crop (tall image)', () => {
    expect(snapCrop(1000, 2000)).toEqual({ left: 1, top: 334, width: 999, height: 1332 });
  });

  it('leaves an image that is already 3:4 whole', () => {
    expect(snapCrop(600, 800)).toEqual({ left: 0, top: 0, width: 600, height: 800 });
    expect(snapCrop(600, 800, { x: 0, y: 0, w: 1, h: 1 })).toEqual({
      left: 0,
      top: 0,
      width: 600,
      height: 800,
    });
  });

  it('keeps the centre of a wide crop and shrinks its width side', () => {
    // 800x400 px around (500, 500) in a 1000x1000 image -> 300x400 centred on the same point.
    const rect = snapCrop(1000, 1000, { x: 0.1, y: 0.3, w: 0.8, h: 0.4 });
    expect(rect).toEqual({ left: 350, top: 300, width: 300, height: 400 });
  });

  it('keeps the centre of a tall crop and shrinks its height', () => {
    // 600x1200 px at the left of a 1000x1200 image: 600x800, centre kept.
    const rect = snapCrop(1000, 1200, { x: 0, y: 0, w: 0.6, h: 1 });
    expect(rect).toEqual({ left: 0, top: 200, width: 600, height: 800 });
  });

  it('moves a rectangle that would leave the image back inside it', () => {
    // The crop's rounded 3:4 box sticks out on the right by rounding: it is clamped.
    const rect = snapCrop(1000, 1000, { x: 0.5, y: 0, w: 0.5001, h: 1 });
    expect(rect).toBeDefined();
    expect(rect!.left + rect!.width).toBeLessThanOrEqual(1000);
    expect(rect!.top + rect!.height).toBeLessThanOrEqual(1000);
    expect(ratio(rect!)).toBe(0);
  });

  it('clamps a crop that overshoots the edge by the tolerance of 0.001', () => {
    const rect = snapCrop(1200, 1600, { x: 0.5, y: 0.5, w: 0.5005, h: 0.5005 });
    expect(rect).toBeDefined();
    expect(rect!.left + rect!.width).toBeLessThanOrEqual(1200);
    expect(rect!.top + rect!.height).toBeLessThanOrEqual(1600);
    expect(ratio(rect!)).toBe(0);
  });

  it('works at the top left and bottom right corners', () => {
    expect(snapCrop(1200, 1600, { x: 0, y: 0, w: 0.5, h: 0.5 })).toEqual({
      left: 0,
      top: 0,
      width: 600,
      height: 800,
    });
    const rect = snapCrop(1200, 1600, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(rect).toEqual({ left: 600, top: 800, width: 600, height: 800 });
  });

  it('is always exactly 3:4 inside the image', () => {
    for (const [w, h] of [
      [1234, 987],
      [987, 1234],
      [4000, 3000],
      [3001, 5003],
    ] as const) {
      const rect = snapCrop(w, h, { x: 0.05, y: 0.11, w: 0.77, h: 0.64 });
      expect(rect).toBeDefined();
      expect(ratio(rect!)).toBe(0);
      expect(rect!.left).toBeGreaterThanOrEqual(0);
      expect(rect!.top).toBeGreaterThanOrEqual(0);
      expect(rect!.left + rect!.width).toBeLessThanOrEqual(w);
      expect(rect!.top + rect!.height).toBeLessThanOrEqual(h);
    }
  });

  it('refuses a rectangle under 300x400 px, and accepts exactly 300x400', () => {
    expect(snapCrop(299, 400)).toBeUndefined();
    expect(snapCrop(300, 399)).toBeUndefined();
    expect(snapCrop(300, 400)).toEqual({ left: 0, top: 0, width: 300, height: 400 });
    expect(snapCrop(2000, 2000, { x: 0, y: 0, w: 0.1, h: 0.1 })).toBeUndefined();
    expect(snapCrop(0, 0)).toBeUndefined();
  });
});

const parse = (crop?: string) =>
  photoUploadFieldsSchema.safeParse({ consent: 'true', ...(crop === undefined ? {} : { crop }) });
describe('the photo fields (decision 54)', () => {
  it('need no consent: none, any value, and an unknown field are all accepted', () => {
    expect(photoUploadFieldsSchema.safeParse({}).success).toBe(true);
    expect(photoUploadFieldsSchema.safeParse({ consent: 'false' }).success).toBe(true);
    const unknown = photoUploadFieldsSchema.safeParse({ surprise: '1' });
    expect(unknown.success).toBe(true);
    expect(unknown.success && 'surprise' in unknown.data).toBe(false);
  });

  it('leave the verification photo asking for its own consent', () => {
    expect(uploadFieldsSchema.safeParse({}).success).toBe(false);
    expect(uploadFieldsSchema.safeParse({ consent: 'true' }).success).toBe(true);
  });
});

describe('the crop field', () => {
  it('is optional', () => {
    const result = parse();
    expect(result.success && result.data.crop).toBeUndefined();
  });

  it('parses a JSON string of fractions', () => {
    const result = parse('{"x":0.1,"y":0,"w":0.8,"h":1}');
    expect(result.success && result.data.crop).toEqual({ x: 0.1, y: 0, w: 0.8, h: 1 });
  });

  it('allows the 0.001 of rounding and nothing more', () => {
    expect(parse('{"x":0.2,"y":0,"w":0.8005,"h":1.001}').success).toBe(true);
    expect(parse('{"x":0.2,"y":0,"w":0.81,"h":1}').success).toBe(false);
    expect(parse('{"x":0,"y":0.5,"w":1,"h":0.502}').success).toBe(false);
  });

  it.each([
    'not json',
    '',
    'null',
    '[]',
    '{"x":0,"y":0,"w":1}',
    '{"x":-0.1,"y":0,"w":1,"h":1}',
    '{"x":0,"y":-1,"w":1,"h":1}',
    '{"x":0,"y":0,"w":0,"h":1}',
    '{"x":0,"y":0,"w":1,"h":-1}',
    '{"x":"0","y":0,"w":1,"h":1}',
    '{"x":1e999,"y":0,"w":1,"h":1}',
    '{"x":0,"y":0,"w":null,"h":1}',
  ])('rejects %s', (crop) => {
    expect(parse(crop).success).toBe(false);
  });
});

async function picture(width: number, height: number, orientation?: number): Promise<Buffer> {
  // Left half white, right half coloured with a dark band on top: any crop changes the picture.
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
<rect width="${width}" height="${height}" fill="#c81e78"/>
<rect width="${width / 2}" height="${height}" fill="#ffffff"/>
<rect width="${width}" height="${height / 5}" fill="#101010"/></svg>`;
  const image = sharp(Buffer.from(svg)).jpeg();
  return (orientation ? image.withMetadata({ orientation }) : image).toBuffer();
}

/** A smooth, non-repeating picture: its hash is stable under re-compression, unlike flat areas. */
async function textured(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      pixels[i] = 128 + 120 * Math.sin((x / width) * 17 + (y / height) * 5);
      pixels[i + 1] = 128 + 120 * Math.cos((y / height) * 13 - (x / width) * 3);
      pixels[i + 2] = 128 + 120 * Math.sin((x / width) * 7 * (y / height) * 11);
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer();
}

describe('processPhoto', () => {
  it('stores exactly 3:4, centred, without a crop', async () => {
    const photo = await usable(await picture(800, 500));
    expect(photo).toBeDefined();
    // 500 px tall: k = 125 -> 375x500.
    expect([photo!.width, photo!.height]).toEqual([375, 500]);
    expect(photo!.width * 4).toBe(photo!.height * 3);
    const info = await sharp(photo!.data).metadata();
    expect([info.width, info.height, info.format]).toEqual([375, 500, 'webp']);
    expect(info.exif).toBeUndefined();
  });

  it('caps at 1200x1600 and never enlarges', async () => {
    const big = await usable(await picture(3000, 4000));
    expect([big!.width, big!.height]).toEqual([1200, 1600]);
    const small = await usable(await picture(450, 600));
    expect([small!.width, small!.height]).toEqual([450, 600]);
  });

  it('cuts the chosen part: the crop of the left half is white', async () => {
    const photo = await usable(await picture(1200, 1600), { x: 0, y: 0.3, w: 0.5, h: 0.6 });
    expect(photo).toBeDefined();
    expect(photo!.width * 4).toBe(photo!.height * 3);
    const { data, info } = await sharp(photo!.data).removeAlpha().raw().toBuffer({
      resolveWithObject: true,
    });
    const mid = ((info.height >> 1) * info.width + (info.width >> 1)) * info.channels;
    expect([data[mid], data[mid + 1], data[mid + 2]].every((v) => (v ?? 0) > 240)).toBe(true);
  });

  it('applies the EXIF rotation before the fractions and the 3:4 rule', async () => {
    // Stored 1600x1200 with orientation 6: it displays as 1200x1600, already 3:4.
    const photo = await usable(await picture(1600, 1200, 6));
    expect([photo!.width, photo!.height]).toEqual([1200, 1600]);
  });

  it.each([
    // Orientation 6 turns the stored left (red) to the top, 8 turns it to the bottom.
    [6, 'top', 'red'],
    [6, 'bottom', 'blue'],
    [8, 'top', 'blue'],
    [8, 'bottom', 'red'],
  ] as const)(
    'cuts an off-centre crop of the rotated picture (orientation %i, %s)',
    async (orientation, part, colour) => {
      // Stored 1600x1200: red left half, blue right half; shown 1200x1600 after the rotation.
      const pixels = Buffer.alloc(1600 * 1200 * 3);
      for (let i = 0; i < 1600 * 1200; i += 1) {
        const red = i % 1600 < 800;
        pixels[i * 3] = red ? 230 : 20;
        pixels[i * 3 + 2] = red ? 20 : 230;
      }
      const source = await sharp(pixels, { raw: { width: 1600, height: 1200, channels: 3 } })
        .jpeg({ quality: 95 })
        .withMetadata({ orientation })
        .toBuffer();
      const crop =
        part === 'top' ? { x: 0.1, y: 0, w: 0.8, h: 0.4 } : { x: 0.1, y: 0.6, w: 0.8, h: 0.4 };
      const photo = await usable(source, crop);
      // 960x640 px -> k = 160: 480x640, 3:4.
      expect([photo.width, photo.height]).toEqual([480, 640]);
      const { data, info } = await sharp(photo.data)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.1, 0.1],
        [0.9, 0.9],
      ] as const) {
        const at = (Math.floor(info.height * fy) * info.width + Math.floor(info.width * fx)) * 3;
        const [r, , b] = [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0];
        expect(colour === 'red' ? r > b + 100 : b > r + 100).toBe(true);
      }
    },
  );

  it('refuses a crop under 300x400, junk, and what is not an image', async () => {
    expect(await processPhoto(await picture(1600, 1200), { x: 0, y: 0, w: 0.1, h: 0.1 })).toBe(
      'too-small',
    );
    expect(await processPhoto(await picture(250, 300))).toBeUndefined();
    expect(await processPhoto(await picture(250, 300), { x: 0, y: 0, w: 1, h: 1 })).toBe(
      'too-small',
    );
    expect(await processPhoto(Buffer.from('<svg/>'))).toBeUndefined();
  });

  it('fingerprints the whole uploaded image, whatever the crop', async () => {
    const source = await textured(1200, 1600);
    const whole = await usable(source);
    const part = await usable(source, { x: 0, y: 0, w: 0.5, h: 0.5 });
    const other = await usable(source, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(part.hash).toBe(whole.hash);
    expect(other.hash).toBe(whole.hash);
    // The crop's own picture looks nothing like it: hashing the crop would have lost the image.
    expect(hashDistance(await dHash(part.data), whole.hash)).toBeGreaterThan(6);
  });
});
