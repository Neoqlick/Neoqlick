import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeFlashService } from '../src/modules/swipe/swipe-flash.service.js';
import { WorkQueue } from '../src/modules/swipe/swipe-flash-queue.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';
import { smoothJpeg } from './flash-fixtures.js';

const codeOf = (res: { body: { code?: string } }) => res.body.code;

const BOX = {
  placeX: '0.2',
  placeY: '0.2',
  placeW: '0.3',
  placeH: '0.1',
  placeRot: '0',
};

/** The order in which a publish answers, and what a refusal leaves behind. */
describe('Flash composer: order of answers and the work queue (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    // The place fields are read only once the terms version that tells about them is in force.
    h = await bootFlash({ archiveFrom: SWIPE_TERMS_VERSION });
  });
  afterEach(async () => {
    h.arrange();
    await h.clean();
  });
  afterAll(async () => {
    await h?.close();
  });

  const publish = (who: Person, fields: Record<string, string | string[]>, file?: Buffer) => {
    let req = request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK');
    for (const [name, value] of Object.entries(fields)) {
      for (const one of Array.isArray(value) ? value : [value]) req = req.field(name, one);
    }
    return file
      ? req.attach('file', file, { filename: 'f.jpg', contentType: 'image/jpeg' })
      : req.attach('file', Buffer.alloc(0), { filename: 'f.jpg', contentType: 'image/jpeg' });
  };

  const files = async () => (await h.storage.list()).length;

  it('still takes the request the current website makes: the file, the mode, the audience and a crop', async () => {
    const who = await h.member();
    const res = await request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('viewMode', 'ONCE')
      .field('audience', 'MATCHES')
      .field('crop', JSON.stringify({ x: 0.1, y: 0.05, w: 0.8, h: 0.9 }))
      .attach('file', await smoothJpeg(2), { filename: 'flash.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ viewMode: 'ONCE', audience: 'MATCHES', status: 'LIVE' });
    const row = await h.prisma.swipeFlash.findFirstOrThrow({ where: { ownerId: who.id } });
    expect([row.stickers, row.altText]).toEqual([null, null]);
    expect(await files()).toBe(1);
  });

  describe('a part sent twice', () => {
    const repeated: [string, Record<string, string | string[]>][] = [
      ['filter', { filter: ['WARM', 'WARM'] }],
      ['stickers', { stickers: ['[]', '[]'] }],
      ['texts', { texts: ['[]', '[]'] }],
      ['altText', { altText: ['a', 'a'] }],
      ['overlay as text', { overlay: ['', ''] }],
      ['placeToken', { placeToken: ['a', 'b'], ...BOX }],
      ['placeText', { placeText: ['a', 'b'], ...BOX }],
      ['placeX', { placeText: 'Bar', ...BOX, placeX: ['0.1', '0.2'] }],
    ];

    it.each(repeated)(
      '%s: a suspended author is told 403 and one on old terms 409, the pipe never answers',
      async (_name, fields) => {
        const suspended = await h.member({ suspended: true });
        const old = await h.member({ terms: '2020-01-01' });
        const image = await smoothJpeg(2);
        expect((await publish(suspended, fields, image)).status).toBe(403);
        expect((await publish(old, fields, image)).status).toBe(409);
        expect(await files()).toBe(0);
      },
    );

    it.each(repeated)(
      '%s: an author in standing is told 400 with the code of the field, and nothing is left',
      async (name, fields) => {
        const who = await h.member();
        const res = await publish(who, fields, await smoothJpeg(2));
        const expected: Record<string, string | undefined> = {
          filter: 'FILTER_INVALID',
          stickers: 'STICKERS_INVALID',
          texts: 'TEXTS_INVALID',
          altText: 'ALT_TEXT_INVALID',
          'overlay as text': 'OVERLAY_INVALID',
          placeToken: 'PLACE_TOKEN_INVALID',
          placeText: 'PLACE_TEXT_INVALID',
          placeX: 'PLACE_BOX_INVALID',
        };
        expect(res.status).toBe(400);
        expect(codeOf(res)).toBe(expected[name]);
        expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
        expect(await files()).toBe(0);
      },
    );
  });

  describe('the work queue', () => {
    it('refuses the ninth request with 503 and Retry-After when two run and eight wait', async () => {
      const who = await h.member();
      const service = h.app.get(SwipeFlashService) as unknown as { work: WorkQueue };
      const original = service.work;
      const queue = new WorkQueue(2, 8, 60_000);
      service.work = queue;
      const gates: (() => void)[] = [];
      const hold = () =>
        queue.run(() => new Promise<void>((resolve) => gates.push(resolve))).catch(() => undefined);
      const occupying = [hold(), hold()];
      const waiting = Array.from({ length: 8 }, () => hold());
      try {
        expect(queue.load).toEqual({ running: 2, waiting: 8 });
        const res = await publish(who, {}, await smoothJpeg(2));
        expect([res.status, codeOf(res)]).toEqual([503, 'FLASH_BUSY']);
        expect(res.headers['retry-after']).toBeDefined();
        // Nothing on disk, no row, and the day's allowance is unspent: the author still publishes.
        expect(await files()).toBe(0);
        expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
      } finally {
        for (let i = 0; i < 10; i += 1) {
          for (const open of gates.splice(0)) open();
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await Promise.all([...occupying, ...waiting]);
        service.work = original;
      }
      const after = await publish(who, {}, await smoothJpeg(2));
      expect(after.status).toBe(201);
    });

    it('refuses with 503 a request that waited for its turn for too long, and writes nothing', async () => {
      const who = await h.member();
      const service = h.app.get(SwipeFlashService) as unknown as { work: WorkQueue };
      const original = service.work;
      const queue = new WorkQueue(1, 8, 40);
      service.work = queue;
      let open!: () => void;
      const occupying = queue.run(() => new Promise<void>((resolve) => (open = resolve)));
      try {
        const res = await publish(who, {}, await smoothJpeg(2));
        expect([res.status, codeOf(res)]).toEqual([503, 'FLASH_BUSY']);
        expect(res.headers['retry-after']).toBeDefined();
        expect(await files()).toBe(0);
        expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
      } finally {
        open();
        await occupying;
        service.work = original;
      }
    });
  });
});
