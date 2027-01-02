import { HttpException } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
} from './hidden-harness.js';

/**
 * New photos carry no mark (`watermarked = false`), and a photo that still carries the old one is
 * replaced by `POST /swipe/photos` with `replaces`: the new photo takes its album and its pinned
 * state, the old one goes by the rule of the owner's delete (removed, or kept hidden for the team
 * when a case is open), a refusal leaves the old one, someone else's or an unknown id is a 404 and
 * an own photo that is deleted, not live or unmarked is a 409 `PHOTO_CHANGED`.
 */
describe('Swipe: replacing a photo with the old watermark (e2e)', () => {
  let h: Hidden;
  let pool: Image[] = [];
  let taken = 0;
  const image = (): Image => pool[taken++]!;

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(90);
  });

  afterEach(async () => {
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: pool.map((one) => one.hash) } },
    });
  });

  afterAll(async () => {
    await h.close();
  });

  /** A LIVE photo that carries the old mark. */
  async function marked(owner: Person, options: { inAlbum?: boolean } = {}) {
    const photo = await h.mk(owner.id, { hash: image().hash, ...options });
    return h.prisma.swipePhoto.update({ where: { id: photo.id }, data: { watermarked: true } });
  }

  const post = async (who: Person, one: Image, fields: Record<string, string> = {}) => {
    let req = request(h.server()).post('/v1/swipe/photos').set(who.auth);
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    return req.attach('file', await jpeg(one.seed), 'photo.jpg');
  };
  const rowsOf = (ownerId: string) =>
    h.prisma.swipePhoto.findMany({ where: { ownerId }, orderBy: { createdAt: 'asc' } });
  const counterOf = (ownerId: string) =>
    h.prisma.swipeProfile.findUniqueOrThrow({
      where: { userId: ownerId },
      select: { uploadsToday: true },
    });
  const fileOf = async (key: string) => (await h.storage.size(key)) !== undefined;

  it('writes a new photo with watermarked false and says so in the owner view', async () => {
    const owner = await h.uploader('rp1');
    const res = await post(owner, image());
    expect([res.status, res.body.watermarked]).toEqual([201, false]);
    const [row] = await rowsOf(owner.id);
    expect(row!.watermarked).toBe(false);
    const list = await request(h.server()).get('/v1/swipe/photos').set(owner.auth);
    expect(list.body.items[0]).toMatchObject({ watermarked: false });
    const old = await marked(owner);
    const again = await request(h.server()).get('/v1/swipe/photos').set(owner.auth);
    expect(again.body.items.find((one: { id: string }) => one.id === old.id)).toMatchObject({
      watermarked: true,
    });
  });

  it('replaces a marked photo with all ten public slots in use: the old row and file go', async () => {
    const owner = await h.uploader('rp2');
    const old = await marked(owner);
    for (let i = 0; i < 9; i += 1) await h.mk(owner.id, { hash: image().hash });
    const before = await counterOf(owner.id);
    const res = await post(owner, image(), { replaces: old.id });
    expect([res.status, res.body.detail]).toEqual([201, undefined]);
    expect(res.body).toMatchObject({ inAlbum: false, watermarked: false, status: 'LIVE' });
    expect(res.body.id).not.toBe(old.id);
    const rows = await rowsOf(owner.id);
    expect(rows).toHaveLength(10);
    expect(rows.find((one) => one.id === old.id)).toBeUndefined();
    expect(await fileOf(old.storageKey!)).toBe(false);
    expect(await fileOf(rows.find((one) => one.id === res.body.id)!.storageKey!)).toBe(true);
    // No upload is counted any more.
    expect((await counterOf(owner.id)).uploadsToday).toBe(before.uploadsToday);
  });

  it('takes the album of the old photo, whatever album the request says', async () => {
    const owner = await h.uploader('rp3');
    const old = await marked(owner, { inAlbum: true });
    for (let i = 0; i < 4; i += 1) await h.mk(owner.id, { hash: image().hash, inAlbum: true });
    const res = await post(owner, image(), { replaces: old.id, album: 'false' });
    expect([res.status, res.body.inAlbum]).toEqual([201, true]);
    const rows = await rowsOf(owner.id);
    expect(rows.filter((one) => one.inAlbum)).toHaveLength(5);
    expect(rows.find((one) => one.id === old.id)).toBeUndefined();
  });

  it('keeps the old photo when the image is refused, and removes the new file', async () => {
    const owner = await h.uploader('rp4');
    const old = await marked(owner);
    const one = image();
    await h.prisma.swipeBlockedHash.create({ data: { hash: one.hash, reason: 'OTHER' } });
    const files = (await h.storage.list()).length;
    const res = await post(owner, one, { replaces: old.id });
    expect(res.status).toBe(400);
    expect(await h.prisma.swipePhoto.findUnique({ where: { id: old.id } })).not.toBeNull();
    expect(await fileOf(old.storageKey!)).toBe(true);
    expect((await h.storage.list()).length).toBe(files);
    expect((await counterOf(owner.id)).uploadsToday ?? 0).toBe(0);
  });

  it('replaces past the old counter of the day: nothing reads it', async () => {
    const owner = await h.uploader('rp5');
    const old = await marked(owner);
    await h.prisma.swipeProfile.update({
      where: { userId: owner.id },
      data: { uploadsToday: 10, uploadsSince: new Date() },
    });
    const res = await post(owner, image(), { replaces: old.id });
    expect(res.status).toBe(201);
    expect(await h.prisma.swipePhoto.findUnique({ where: { id: old.id } })).toBeNull();
  });

  it('carries the pinned state to the new photo', async () => {
    const owner = await h.uploader('rp8');
    const old = await marked(owner, { inAlbum: true });
    await h.prisma.swipePhoto.update({ where: { id: old.id }, data: { highlight: true } });
    const res = await post(owner, image(), { replaces: old.id });
    expect([res.status, res.body.highlight, res.body.inAlbum]).toEqual([201, true, true]);
  });

  it('with an open report: same answer, and the old photo is kept hidden for the team', async () => {
    const owner = await h.uploader('rp9');
    const reporter = await h.member('rp9r');
    const old = await marked(owner);
    await h.prisma.swipeReport.create({
      data: { reporterId: reporter.id, reportedId: owner.id, photoId: old.id, reason: 'SPAM' },
    });
    for (let i = 0; i < 9; i += 1) await h.mk(owner.id, { hash: image().hash });
    const res = await post(owner, image(), { replaces: old.id });
    expect([res.status, res.body.detail]).toEqual([201, undefined]);
    // Kept, as the owner's delete keeps it: hidden, deleted, with its file, and not counted.
    expect(await h.look(old.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
    const list = await request(h.server()).get('/v1/swipe/photos').set(owner.auth);
    expect(list.body.items.find((one: { id: string }) => one.id === old.id)).toBeUndefined();
    const live = await h.prisma.swipePhoto.count({
      where: { ownerId: owner.id, status: 'LIVE', deletedAt: null },
    });
    expect(live).toBe(10);
  });

  it('with an open removal request: the request has already hidden the photo, so it is a 409', async () => {
    const owner = await h.uploader('rp10');
    const old = await marked(owner);
    await h.takedown(old.ref, 'SPAM');
    const res = await post(owner, image(), { replaces: old.id });
    expect([res.status, res.body.code]).toEqual([409, 'PHOTO_CHANGED']);
    expect(await h.look(old.id)).toMatchObject({ status: 'HIDDEN', kept: false });
  });

  describe('refusals change nothing', () => {
    const cases: [string, number, (owner: Person, other: Person) => Promise<string>][] = [
      ['somebody else’s photo', 404, async (_owner, other) => (await marked(other)).id],
      ['a photo that does not exist', 404, async () => '99999999-9999-4999-8999-999999999999'],
      [
        'a photo with no old mark',
        409,
        async (owner) => (await h.mk(owner.id, { hash: image().hash })).id,
      ],
      [
        'a hidden photo',
        409,
        async (owner) => {
          const photo = await marked(owner);
          await h.prisma.swipePhoto.update({
            where: { id: photo.id },
            data: { status: 'HIDDEN', hiddenByTeam: true },
          });
          return photo.id;
        },
      ],
      [
        'a photo the owner deleted (kept for the team)',
        409,
        async (owner) => {
          const photo = await marked(owner);
          await h.prisma.swipePhoto.update({
            where: { id: photo.id },
            data: { status: 'HIDDEN', deletedAt: new Date() },
          });
          return photo.id;
        },
      ],
    ];
    for (const [name, code, build] of cases) {
      it(`${name}: ${code}`, async () => {
        const owner = await h.uploader('rq');
        const other = await h.member('rqo');
        const target = await build(owner, other);
        const files = (await h.storage.list()).length;
        const count = await h.prisma.swipePhoto.count({ where: { ownerId: owner.id } });
        const res = await post(owner, image(), { replaces: target });
        expect([res.status, res.body.code]).toEqual([
          code,
          code === 409 ? 'PHOTO_CHANGED' : undefined,
        ]);
        expect(await h.prisma.swipePhoto.count({ where: { ownerId: owner.id } })).toBe(count);
        expect((await h.storage.list()).length).toBe(files);
        expect((await counterOf(owner.id)).uploadsToday ?? 0).toBe(0);
        await h.prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
      });
    }

    it('an id that is not a UUID is a 400', async () => {
      const owner = await h.uploader('rp6');
      const res = await post(owner, image(), { replaces: 'not-an-id' });
      expect(res.status).toBe(400);
    });
  });

  it('two concurrent replaces of the same photo: one new photo, the other is refused, no orphan file', async () => {
    const owner = await h.uploader('rp7');
    const old = await marked(owner);
    const before = (await h.storage.list()).length;
    const attempt = async (one: Image) => {
      try {
        return (
          await h.swipe.uploadPhoto(
            owner.id,
            await jpeg(one.seed),
            new Date(),
            false,
            undefined,
            old.id,
          )
        ).id;
      } catch (error) {
        if (error instanceof HttpException) return error.getStatus();
        throw error;
      }
    };
    const results = await Promise.all([attempt(image()), attempt(image())]);
    // The loser finds the old photo gone (404) or already replaced (409).
    expect(results.filter((one) => one === 404 || one === 409)).toHaveLength(1);
    expect(results.filter((one) => typeof one === 'string')).toHaveLength(1);
    const rows = await rowsOf(owner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(results.find((one) => typeof one === 'string'));
    expect(await fileOf(old.storageKey!)).toBe(false);
    expect((await h.storage.list()).length).toBe(before);
    expect((await counterOf(owner.id)).uploadsToday).toBeNull();
  });
});
