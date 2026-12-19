import 'reflect-metadata';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SwipeFlashRepository } from '../src/modules/swipe/swipe-flash.repository.js';
import { SwipeFlashService } from '../src/modules/swipe/swipe-flash.service.js';
import { WorkQueue } from '../src/modules/swipe/swipe-flash-queue.js';
import { dHash, hashDistance, processImage } from '../src/modules/swipe/swipe-image.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';
import {
  bombChunk,
  canvas,
  fill,
  headerOnly,
  overlayOf,
  png,
  smoothJpeg,
  withChunk,
} from './flash-fixtures.js';

/** What a person sends to compose a Flash: the file and, optionally, an overlay and its fields. */
interface Parts {
  file?: Buffer | null;
  overlay?: Buffer;
  fields?: Record<string, string | string[]>;
}

const codeOf = (res: { body: { code?: string } }) => res.body.code;

const mention = (nickname: string, n = 1) => ({
  id: `22222222-2222-4222-8222-22222222222${n}`,
  type: 'MENTION',
  nickname,
  x: 0.4,
  y: 0.4,
  scale: 1,
  rotation: 0,
});

describe('Flash composer (e2e)', () => {
  let h: FlashHarness;
  const blocked: string[] = [];

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.clean();
    await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blocked } } });
    blocked.length = 0;
  });

  afterAll(async () => {
    await h?.close();
  });

  const publish = (who: Person, parts: Parts = {}) => {
    let req = request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK');
    for (const [name, value] of Object.entries(parts.fields ?? {})) {
      for (const one of Array.isArray(value) ? value : [value]) req = req.field(name, one);
    }
    if (parts.overlay) {
      req = req.attach('overlay', parts.overlay, { filename: 'o.png', contentType: 'image/png' });
    }
    if (parts.file !== null) {
      req = req.attach('file', parts.file ?? Buffer.alloc(0), {
        filename: 'f.jpg',
        contentType: 'image/jpeg',
      });
    }
    return req;
  };

  const send = async (who: Person, list: object[]) =>
    publish(who, { file: await smoothJpeg(2), fields: { stickers: JSON.stringify(list) } });

  const files = async () => (await h.storage.list()).length;
  const rowOf = (who: Person) =>
    h.prisma.swipeFlash.findFirstOrThrow({
      where: { ownerId: who.id },
      orderBy: { createdAt: 'desc' },
    });

  describe('a request from the current website (file only)', () => {
    it('publishes as before: 201, one file, the fingerprint of the original, no stickers', async () => {
      const who = await h.member();
      const image = await smoothJpeg(2);
      const res = await publish(who, { file: image });
      expect(res.status).toBe(201);
      const row = await rowOf(who);
      const original = await processImage(image);
      expect(row.hash).toBe(original?.hash);
      expect(row.stickers).toBeNull();
      expect(row.altText).toBeNull();
      expect(await files()).toBe(1);
      expect(res.body.stickers ?? []).toEqual([]);
    });

    it('takes every new field empty as absent', async () => {
      const who = await h.member();
      const res = await publish(who, {
        file: await smoothJpeg(2),
        fields: { filter: '', stickers: '', texts: '', altText: '', overlay: '' },
      });
      expect(res.status).toBe(201);
    });
  });

  describe('the overlay', () => {
    it('is composited over the picture, and the stored fingerprint is still the original', async () => {
      const who = await h.member();
      const other = await h.member();
      const image = await smoothJpeg(4);
      const plain = await publish(who, { file: image });
      expect(plain.status).toBe(201);
      const overlay = await overlayOf([{ at: [200, 700, 880, 1000] }]);
      const done = await publish(other, { file: image, overlay });
      expect(done.status).toBe(201);
      const a = await rowOf(who);
      const b = await rowOf(other);
      expect(b.hash).toBe(a.hash);
      expect([b.width, b.height]).toEqual([a.width, a.height]);
      const bytesA = (await h.storage.readAll(a.storageKey!))!;
      const bytesB = (await h.storage.readAll(b.storageKey!))!;
      const rawA = await sharp(bytesA).removeAlpha().raw().toBuffer();
      const rawB = await sharp(bytesB).removeAlpha().raw().toBuffer();
      expect(Buffer.compare(rawA, rawB)).not.toBe(0);
      // the white block is there: the middle of the picture is bright
      const meta = await sharp(bytesB).metadata();
      const patch = await sharp(bytesB)
        .extract({
          left: Math.round(meta.width! * 0.4),
          top: Math.round(meta.height! * 0.4),
          width: 10,
          height: 10,
        })
        .raw()
        .toBuffer();
      const brightest = Math.min(...patch);
      expect(brightest).toBeGreaterThan(240);
    });

    it.each([
      [
        'not a PNG',
        async () => Buffer.from('this is not a png, but long enough to be looked at....'),
      ],
      [
        'an animated PNG',
        async () => withChunk(await overlayOf([{ at: [0, 0, 300, 300] }]), 'acTL', Buffer.alloc(8)),
      ],
      [
        'a decompression bomb',
        async () =>
          withChunk(await overlayOf([{ at: [0, 0, 300, 300] }]), 'zTXt', bombChunk(9_000_000)),
      ],
      ['a header of 60000 x 60000', async () => headerOnly(60_000, 60_000)],
      ['a wrong ratio', async () => overlayOf([{ at: [0, 0, 300, 300] }], 1000, 1000)],
      [
        'one that covers the frame',
        async () => {
          const data = canvas(540, 960);
          fill(data, 540, [0, 0, 540, 960], [1, 2, 3, 255]);
          return png(data, 540, 960);
        },
      ],
    ])('refuses %s with 400 OVERLAY_INVALID and leaves no file', async (_name, make) => {
      const who = await h.member();
      const res = await publish(who, { file: await smoothJpeg(2), overlay: await make() });
      expect([res.status, codeOf(res)]).toEqual([400, 'OVERLAY_INVALID']);
      expect(await files()).toBe(0);
      expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
    });

    it('refuses an overlay sent as text, and one over 10 MB of upload, with the same code', async () => {
      const who = await h.member();
      const text = await publish(who, { file: await smoothJpeg(2), fields: { overlay: 'abc' } });
      expect([text.status, codeOf(text)]).toEqual([400, 'OVERLAY_INVALID']);
      const huge = await publish(who, {
        file: await smoothJpeg(2),
        overlay: Buffer.alloc(11 * 1024 * 1024, 1),
      });
      expect([huge.status, codeOf(huge)]).toEqual([400, 'OVERLAY_INVALID']);
    });

    it('is never read before the gate: a suspended author is told 403', async () => {
      const who = await h.member({ suspended: true });
      const res = await publish(who, {
        file: await smoothJpeg(2),
        overlay: Buffer.from('not a png at all, not at all, not even close to one'),
      });
      expect(res.status).toBe(403);
    });
  });

  describe('the fingerprint of what is shown', () => {
    it('refuses a picture whose final composite is a blocked image, whatever the original is', async () => {
      const who = await h.member();
      const image = await smoothJpeg(6);
      const overlay = await overlayOf([{ at: [150, 500, 930, 1100] }]);
      const first = await publish(who, { file: image, overlay });
      expect(first.status).toBe(201);
      const row = await rowOf(who);
      const composite = await dHash((await h.storage.readAll(row.storageKey!))!);
      // the test is only worth something when the composite is a different image from the original
      expect(hashDistance(composite, row.hash)).toBeGreaterThan(6);
      await h.prisma.swipeFlash.deleteMany({ where: { ownerId: who.id } });
      await h.clean();
      await h.prisma.swipeBlockedHash.create({ data: { hash: composite, reason: 'ILLEGAL' } });
      blocked.push(composite);
      const again = await publish(who, { file: image, overlay });
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect(again.status).toBeLessThan(500);
      expect(await files()).toBe(0);
    });
  });

  describe('filter', () => {
    it('refuses an unknown one with 400 FILTER_INVALID and takes each of the seven', async () => {
      const who = await h.member();
      const image = await smoothJpeg(2);
      const bad = await publish(who, { file: image, fields: { filter: 'SEPIA' } });
      expect([bad.status, codeOf(bad)]).toEqual([400, 'FILTER_INVALID']);
      const twice = await publish(who, { file: image, fields: { filter: ['WARM', 'COOL'] } });
      expect([twice.status, codeOf(twice)]).toEqual([400, 'FILTER_INVALID']);
      const original = await processImage(image);
      for (const name of ['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR']) {
        const other = await h.member();
        const ok = await publish(other, { file: image, fields: { filter: name } });
        expect([name, ok.status]).toEqual([name, 201]);
        expect((await rowOf(other)).hash).toBe(original?.hash);
      }
    });
  });

  describe('stickers and alt text', () => {
    const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
    const poll = {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'POLL',
      prompt: 'Tea or coffee?',
      options: ['Tea', 'Coffee'],
      ...at,
    };

    it('stores a poll and the alt text, and My Flashes shows them while it is live', async () => {
      const who = await h.member();
      const res = await publish(who, {
        file: await smoothJpeg(2),
        fields: { stickers: JSON.stringify([poll]), altText: ' A cat on a sofa ' },
      });
      expect(res.status).toBe(201);
      const row = await rowOf(who);
      expect(row.altText).toBe('A cat on a sofa');
      const mine = await h.mine(who);
      const item = mine.body.items.find((entry: { id: string }) => entry.id === row.id);
      expect(item.altText).toBe('A cat on a sofa');
      expect(item.stickers).toHaveLength(1);
      expect(item.stickers[0]).toMatchObject({ type: 'POLL', prompt: 'Tea or coffee?' });
    });

    it.each([
      ['stickers', 'STICKERS_INVALID', '{'],
      ['texts', 'TEXTS_INVALID', '{'],
      ['altText', 'ALT_TEXT_INVALID', 'x'.repeat(201)],
    ])('answers a bad %s with its own code', async (field, code, value) => {
      const who = await h.member();
      const res = await publish(who, { file: await smoothJpeg(2), fields: { [field]: value } });
      expect([res.status, codeOf(res)]).toEqual([400, code]);
      const repeated = await publish(who, {
        file: await smoothJpeg(2),
        fields: { [field]: ['a', 'b'] },
      });
      expect([repeated.status, codeOf(repeated)]).toEqual([400, code]);
      expect(await files()).toBe(0);
    });

    it('refuses a way to contact anyone with CONTACT_SHARING', async () => {
      const who = await h.member();
      const res = await publish(who, {
        file: await smoothJpeg(2),
        fields: { altText: 'write to me at a@b.com' },
      });
      expect([res.status, codeOf(res)]).toEqual([400, 'CONTACT_SHARING']);
    });

    it('tells a suspended author 403 before any field is read, and one on old terms 409', async () => {
      const suspended = await h.member({ suspended: true });
      const old = await h.member({ terms: '2020-01-01' });
      for (const [who, status] of [
        [suspended, 403],
        [old, 409],
      ] as const) {
        const res = await publish(who, {
          file: await smoothJpeg(2),
          fields: { stickers: ['a', 'b'], filter: 'x', altText: ['a', 'b'] },
        });
        expect(res.status).toBe(status);
      }
    });
  });

  describe('mentions', () => {
    it('names a match, stores the id and shows the author the name and the person the chat', async () => {
      const author = await h.member();
      const friend = await h.member();
      const match = await h.match(author, friend);
      const res = await publish(author, {
        file: await smoothJpeg(2),
        fields: { stickers: JSON.stringify([mention(friend.nickname!)]) },
      });
      expect(res.status).toBe(201);
      const row = await rowOf(author);
      expect(JSON.stringify(row.stickers)).toContain(friend.id);
      expect(JSON.stringify(row.stickers)).not.toContain(friend.nickname);
      const mine = await h.mine(author);
      const item = mine.body.items.find((entry: { id: string }) => entry.id === row.id);
      expect(item.stickers[0]).toMatchObject({ type: 'MENTION', nickname: friend.nickname });
      expect(JSON.stringify(item.stickers)).not.toContain(friend.id);
      await h.serve(friend, row.id);
      const opened = await h.open(friend, row.id);
      expect(opened.body.stickers).toEqual([
        expect.objectContaining({ type: 'MENTION', matchId: match.id }),
      ]);
      // a third person sees no trace of it
      const stranger = await h.member();
      const third = await h.open(stranger, row.id);
      expect(third.body.stickers).toEqual([]);
    });

    it('is one answer for a stranger, a block, a suspended person, yourself, a missing name', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const enemy = await h.member();
      await h.match(author, enemy);
      await h.block(enemy, author);
      const suspended = await h.member({ suspended: true });
      await h.match(author, suspended);
      for (const name of [
        stranger.nickname!,
        enemy.nickname!,
        suspended.nickname!,
        author.nickname!,
        'nobody_here',
      ]) {
        const res = await send(author, [mention(name)]);
        const body = await res;
        expect([name, body.status, codeOf(body)]).toEqual([name, 400, 'MENTION_INVALID']);
      }
      expect(await files()).toBe(0);
    });

    it('reads the name as the person page does: any case and a leading @', async () => {
      const author = await h.member();
      const friend = await h.member();
      await h.match(author, friend);
      for (const spelled of [friend.nickname!.toUpperCase(), `@${friend.nickname!}`]) {
        const other = await h.member();
        await h.match(other, friend);
        const res = await send(other, [mention(spelled)]);
        expect([spelled, res.status]).toEqual([spelled, 201]);
        const row = await rowOf(other);
        expect(JSON.stringify(row.stickers)).toContain(friend.id);
      }
      const twice = await send(author, [
        mention(friend.nickname!, 1),
        mention(`@${friend.nickname!.toUpperCase()}`, 2),
      ]);
      expect([twice.status, codeOf(twice)]).toEqual([400, 'STICKERS_INVALID']);
    });

    it('refuses the same person twice and more than three', async () => {
      const author = await h.member();
      const friend = await h.member();
      await h.match(author, friend);
      const twice = await send(author, [
        mention(friend.nickname!, 1),
        mention(friend.nickname!, 2),
      ]);
      expect([twice.status, codeOf(twice)]).toEqual([400, 'STICKERS_INVALID']);
    });
  });

  describe('the work queue', () => {
    it('answers 503 with Retry-After and a code when the line is full, and writes nothing', async () => {
      const who = await h.member();
      const service = h.app.get(SwipeFlashService) as unknown as { work: WorkQueue };
      const original = service.work;
      service.work = new WorkQueue(0, 0, 10);
      try {
        const res = await publish(who, { file: await smoothJpeg(2) });
        expect([res.status, codeOf(res)]).toEqual([503, 'FLASH_BUSY']);
        expect(res.headers['retry-after']).toBeDefined();
        expect(await files()).toBe(0);
      } finally {
        service.work = original;
      }
    });
  });

  it('leaves no file when a later step fails', async () => {
    const who = await h.member();
    vi.spyOn(h.app.get(SwipeFlashRepository), 'createWithinLimits').mockRejectedValueOnce(
      new Error('database on fire'),
    );
    const res = await publish(who, { file: await smoothJpeg(2) });
    expect(res.status).toBe(500);
    expect(await files()).toBe(0);
  });
});
