import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FLASH_LIMITS, DEFAULT_FLASH_LIMITS } from '../src/modules/swipe/swipe-flash.rules.js';
import { processImage } from '../src/modules/swipe/swipe-image.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';
import { smoothJpeg } from './flash-fixtures.js';

const seen = (res: { status: number; body: { code?: string; detail?: string } }) => [
  res.status,
  res.body.code,
  res.body.detail,
];

/**
 * Every refusal of the publish carries a machine `code`, next to the English message the deployed
 * website still matches: both are asserted, so neither can drift.
 */
describe('Flash publish: a code on every refusal, the message unchanged (e2e)', () => {
  let h: FlashHarness;
  const blocked: string[] = [];
  const limits = () => h.app.get<{ live: number; perDay: number; serverCap: number }>(FLASH_LIMITS);

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    Object.assign(limits(), DEFAULT_FLASH_LIMITS);
    h.arrange();
    await h.clean();
    await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blocked } } });
    blocked.length = 0;
  });
  afterAll(async () => {
    await h?.close();
  });

  const publish = (who: Person, file?: Buffer | 'text') => {
    let req = request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK');
    if (file === 'text') req = req.attach('file', Buffer.from('not an image at all'), 'f.jpg');
    else if (file) req = req.attach('file', file, 'f.jpg');
    return req;
  };

  it('says IMAGE_REFUSED for a removed image', async () => {
    const who = await h.member();
    const photo = await smoothJpeg(4);
    const hash = (await processImage(photo))!.hash;
    await h.prisma.swipeBlockedHash.create({ data: { hash, reason: 'ILLEGAL' } });
    blocked.push(hash);
    expect(seen(await publish(who, photo))).toEqual([
      400,
      'IMAGE_REFUSED',
      'This image was removed from Swipe and cannot be uploaded',
    ]);
  });

  it('says IMAGE_INVALID for a file that is no image', async () => {
    const who = await h.member();
    expect(seen(await publish(who, 'text'))).toEqual([
      400,
      'IMAGE_INVALID',
      'Only PNG, JPEG and WebP photos are accepted',
    ]);
  });

  it('says FILE_REQUIRED when there is no file', async () => {
    const who = await h.member();
    expect(seen(await publish(who))).toEqual([
      400,
      'FILE_REQUIRED',
      'Send the image in a multipart field called "file"',
    ]);
  });

  it('says FLASH_LIVE_FULL, FLASH_DAY_FULL and FLASH_SERVER_FULL for the three limits', async () => {
    const who = await h.member();
    const photo = await smoothJpeg(5);
    limits().live = 0;
    expect(seen(await publish(who, photo))).toEqual([
      409,
      'FLASH_LIVE_FULL',
      'You already have the most Flashes you can have live',
    ]);
    Object.assign(limits(), DEFAULT_FLASH_LIMITS, { perDay: 0 });
    expect(seen(await publish(who, photo))).toEqual([
      429,
      'FLASH_DAY_FULL',
      'Too many Flashes today: try again tomorrow',
    ]);
    Object.assign(limits(), DEFAULT_FLASH_LIMITS, { serverCap: 0 });
    expect(seen(await publish(who, photo))).toEqual([
      429,
      'FLASH_SERVER_FULL',
      'Flash is busy right now: try again later',
    ]);
  });

  it('says TERMS_NOT_ACCEPTED and ACCOUNT_SUSPENDED from the gate every Swipe route shares', async () => {
    const old = await h.member({ terms: '0' });
    const photo = await smoothJpeg(6);
    expect(seen(await publish(old, photo))).toEqual([
      409,
      'TERMS_NOT_ACCEPTED',
      'Confirm your age and accept the rules first',
    ]);
    const suspended = await h.member({ suspended: true });
    expect(seen(await publish(suspended, photo))).toEqual([
      403,
      'ACCOUNT_SUSPENDED',
      'Your account is suspended',
    ]);
    // Another Swipe route behind the same gate.
    const deck = await request(h.server()).get('/v1/swipe/deck').set(old.auth);
    expect([deck.status, deck.body.code]).toEqual([409, 'TERMS_NOT_ACCEPTED']);
  });

  it('says ACCOUNT_SUSPENDED for a shared suspension on a route with its own gate, and TERMS_NOT_ACCEPTED for no profile on reports', async () => {
    const who = await h.member();
    await h.prisma.adultSuspension.create({
      data: { userId: who.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
    });
    const circles = await request(h.server()).get('/v1/swipe/flashes').set(who.auth);
    expect(seen(circles)).toEqual([403, 'ACCOUNT_SUSPENDED', 'Your account is suspended']);
    const none = await h.member({ entered: false });
    const report = await request(h.server())
      .post('/v1/swipe/reports')
      .set(none.auth)
      .send({ flashId: '00000000-0000-4000-8000-000000000000', reason: 'SPAM' });
    expect(seen(report)).toEqual([
      409,
      'TERMS_NOT_ACCEPTED',
      'Confirm your age and accept the rules first',
    ]);
  });

  it('gives the profile photo upload the same codes for a missing or invalid file', async () => {
    const who = await h.member();
    const none = await request(h.server())
      .post('/v1/swipe/photos')
      .set(who.auth)
      .field('consent', 'true');
    expect(seen(none)).toEqual([
      400,
      'FILE_REQUIRED',
      'Send the image in a multipart field called "file"',
    ]);
    const bad = await request(h.server())
      .post('/v1/swipe/photos')
      .set(who.auth)
      .field('consent', 'true')
      .attach('file', Buffer.from('not an image at all'), 'f.jpg');
    expect(seen(bad)).toEqual([
      400,
      'IMAGE_INVALID',
      'Only PNG, JPEG and WebP photos are accepted',
    ]);
  });
});
