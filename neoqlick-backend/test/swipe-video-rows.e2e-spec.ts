import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SwipeService } from '../src/modules/swipe/swipe.service.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { SwipeStorage } from '../src/modules/swipe/swipe.storage.js';
import { bootFlash, HOUR, type FlashHarness, type Person } from './flash-harness.js';

/**
 * A video is a photo or Flash row of `kind = VIDEO` that may have no file yet (`PROCESSING`) or no
 * file ever (`FAILED`). Nothing makes one yet, so the rows are written by hand, and every reader of
 * photos and Flashes is asked what it does with them: only their owner sees a row that is not
 * ready, and nobody can decide about it.
 */
describe('Swipe: rows of videos that are not ready, in every list (e2e)', () => {
  let h: FlashHarness;
  let photos: SwipeStorage;
  let swipe: SwipeService;
  let prisma: PrismaService;

  beforeAll(async () => {
    h = await bootFlash();
    prisma = h.prisma;
    photos = h.app.get(SwipeStorage);
    swipe = h.app.get(SwipeService);
  });
  afterEach(async () => {
    await h.clean();
    for (const stored of await photos.list()) await photos.remove(stored.key);
    await prisma.swipePhoto.deleteMany({
      where: { owner: { email: { endsWith: `${h.tag}@neoqlick.test` } } },
    });
  });
  afterAll(async () => {
    await h.close();
  });

  // eslint-disable-next-line unicorn/consistent-function-scoping
  const newRef = () => `VR${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;

  /** A photo row: a picture, a video that waits or failed (no file), or a ready video (a file and a cover). */
  async function photo(
    owner: Person,
    kind: 'PHOTO' | 'WAITING' | 'FAILED' | 'VIDEO',
    extra: { inAlbum?: boolean } = {},
  ) {
    const ready = kind === 'PHOTO' || kind === 'VIDEO';
    const storageKey = ready ? await photos.write(Buffer.from(`file-${randomUUID()}`)) : null;
    const posterKey =
      kind === 'VIDEO' ? await photos.write(Buffer.from(`cover-${randomUUID()}`)) : null;
    return prisma.swipePhoto.create({
      data: {
        ref: newRef(),
        ownerId: owner.id,
        storageKey,
        posterKey,
        width: 720,
        height: 960,
        hash: '0000000000000000',
        reviewedAt: new Date(),
        status: kind === 'WAITING' ? 'PROCESSING' : kind === 'FAILED' ? 'FAILED' : 'LIVE',
        kind: kind === 'PHOTO' ? 'PHOTO' : 'VIDEO',
        durationSeconds: kind === 'PHOTO' ? null : 12,
        failure: kind === 'FAILED' ? 'unreadable' : null,
        inAlbum: extra.inAlbum ?? false,
      },
    });
  }

  async function person(country: string) {
    return h.member({ country, onlyCountry: true });
  }

  it('keeps a person with only videos that are not ready out of the deck, and shows them to their owner', async () => {
    const country = await h.newCountry();
    const owner = await person(country);
    const viewer = await person(country);
    const waiting = await photo(owner, 'WAITING');
    const failed = await photo(owner, 'FAILED');
    const deck = await request(h.server()).get('/v1/swipe/deck').set(viewer.auth);
    expect(deck.status).toBe(200);
    expect(deck.body.items.map((card: { nickname: string }) => card.nickname)).not.toContain(
      owner.nickname,
    );
    // Their own list shows what they made, each with its state.
    const mine = await request(h.server()).get('/v1/swipe/photos').set(owner.auth);
    const byId = new Map(mine.body.items.map((item: { id: string }) => [item.id, item]));
    expect(byId.get(waiting.id)).toMatchObject({ status: 'PROCESSING' });
    expect(byId.get(failed.id)).toMatchObject({ status: 'FAILED' });
    // A live photo next to them brings the person into the deck with that photo only.
    const live = await photo(owner, 'PHOTO');
    const again = await request(h.server()).get('/v1/swipe/deck').set(viewer.auth);
    const card = again.body.items.find(
      (one: { nickname: string }) => one.nickname === owner.nickname,
    );
    expect(card.photos.map((one: { id: string }) => one.id)).toEqual([live.id]);
  });

  it('leaves the rows that are not ready off the profile page, the album and the count of the album', async () => {
    const country = await h.newCountry();
    const owner = await person(country);
    const viewer = await person(country);
    const live = await photo(owner, 'PHOTO');
    await photo(owner, 'WAITING');
    await photo(owner, 'FAILED');
    const inAlbum = await photo(owner, 'WAITING', { inAlbum: true });
    const page = await request(h.server())
      .get(`/v1/swipe/people/${owner.nickname}`)
      .set(viewer.auth);
    expect(page.status).toBe(200);
    expect(page.body.photos.map((one: { id: string }) => one.id)).toEqual([live.id]);
    const repository = h.app.get(SwipeRepository);
    expect((await repository.albumOf(owner.id)).map((one) => one.id)).not.toContain(inAlbum.id);
    expect((await repository.albumCounts([owner.id])).get(owner.id) ?? 0).toBe(0);
  });

  it('never serves a row without a file, and not a video through the picture route', async () => {
    const owner = await person(await h.newCountry());
    const waiting = await photo(owner, 'WAITING');
    const failed = await photo(owner, 'FAILED');
    const video = await photo(owner, 'VIDEO');
    for (const row of [waiting, failed, video]) {
      const res = await request(h.server()).get(`/v1/swipe/photos/${row.id}/file`).set(owner.auth);
      expect([row.id, res.status]).toEqual([row.id, 404]);
    }
    const picture = await photo(owner, 'PHOTO');
    const ok = await request(h.server()).get(`/v1/swipe/photos/${picture.id}/file`).set(owner.auth);
    expect(ok.status).toBe(200);
  });

  it('keeps them out of the team lists and out of every decision, by id or by ref', async () => {
    const owner = await person(await h.newCountry());
    const admin = await h.member({ role: 'ADMIN' });
    const waiting = await photo(owner, 'WAITING');
    const failed = await photo(owner, 'FAILED');
    for (const status of ['PENDING', 'LIVE', 'REJECTED', 'HIDDEN']) {
      const list = await request(h.server())
        .get(`/v1/admin/swipe/photos?status=${status}`)
        .set(admin.auth);
      const ids = list.body.items.map((one: { id: string }) => one.id);
      expect(ids).not.toContain(waiting.id);
      expect(ids).not.toContain(failed.id);
    }
    for (const row of [waiting, failed]) {
      for (const action of ['reject', 'hide', 'approve']) {
        const res = await request(h.server())
          .post(`/v1/admin/swipe/photos/${row.id}/${action}`)
          .set(admin.auth)
          .send({ reason: 'test' });
        // Nothing is decided: a refusal, or (rejecting) nothing at all, and the row stays as it was.
        expect([action, [204, 404, 409].includes(res.status)]).toEqual([action, true]);
      }
      const after = await prisma.swipePhoto.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.status).toBe(row.status);
    }
    // A removal request that names one of them matches nothing.
    const opened = await swipe.takedown({
      email: `victim-${h.tag}@example.com`,
      locale: 'en',
      reason: 'MINOR',
      ref: waiting.ref,
      details: 'x',
    } as never);
    const takedown = await prisma.swipeTakedown.findUniqueOrThrow({ where: { id: opened.id } });
    expect(takedown.photoId).toBeNull();
    await prisma.swipeTakedown.delete({ where: { id: opened.id } });
  });

  it('deletes a row that is not ready with no file to remove, and a ready video with both files', async () => {
    const owner = await person(await h.newCountry());
    const waiting = await photo(owner, 'WAITING');
    expect(
      (await request(h.server()).delete(`/v1/swipe/photos/${waiting.id}`).set(owner.auth)).status,
    ).toBe(204);
    expect(await prisma.swipePhoto.findUnique({ where: { id: waiting.id } })).toBeNull();
    const video = await photo(owner, 'VIDEO');
    expect(await photos.size(video.storageKey!)).toBeDefined();
    expect(await photos.size(video.posterKey!)).toBeDefined();
    expect(
      (await request(h.server()).delete(`/v1/swipe/photos/${video.id}`).set(owner.auth)).status,
    ).toBe(204);
    expect(await photos.size(video.storageKey!)).toBeUndefined();
    expect(await photos.size(video.posterKey!)).toBeUndefined();
  });

  it('counts covers as files in use, so the hourly sweep keeps them, and still removes strays', async () => {
    const owner = await person(await h.newCountry());
    const video = await photo(owner, 'VIDEO');
    await photo(owner, 'WAITING');
    const stray = await photos.write(Buffer.from('stray'));
    const removed = await swipe.cleanupFiles(new Date(Date.now() + 3 * HOUR));
    expect(removed).toBe(1);
    expect(await photos.size(stray)).toBeUndefined();
    expect(await photos.size(video.storageKey!)).toBeDefined();
    expect(await photos.size(video.posterKey!)).toBeDefined();
  });

  it('keeps a REJECTED row out of the list of files in use and removes both its files', async () => {
    const owner = await person(await h.newCountry());
    const admin = await h.member({ role: 'ADMIN' });
    const video = await photo(owner, 'VIDEO');
    const res = await request(h.server())
      .post(`/v1/admin/swipe/photos/${video.id}/reject`)
      .set(admin.auth)
      .send({ reason: 'test' });
    expect(res.status).toBe(204);
    expect(await photos.size(video.storageKey!)).toBeUndefined();
    expect(await photos.size(video.posterKey!)).toBeUndefined();
  });

  // ---- Flashes ---------------------------------------------------------------------------------

  it('shows a Flash that is not ready only to its author, and opens it for nobody', async () => {
    const author = await h.member();
    const viewer = await h.member();
    const waiting = await h.flash(author, { status: 'PROCESSING', kind: 'VIDEO', file: false });
    const failed = await h.flash(author, {
      status: 'FAILED',
      kind: 'VIDEO',
      file: false,
      failure: 'busy',
    });
    const mine = await h.mine(author);
    const byId = new Map(mine.body.items.map((item: { id: string }) => [item.id, item]));
    expect(byId.get(waiting.id)).toMatchObject({ status: 'PROCESSING' });
    expect(byId.get(failed.id)).toMatchObject({ status: 'FAILED' });
    const tray = await h.circles(viewer);
    expect(JSON.stringify(tray.body)).not.toContain(waiting.id);
    for (const row of [waiting, failed]) {
      expect((await h.closed(viewer, row.id)).status).toBe(404);
      expect((await h.open(viewer, row.id)).status).toBe(404);
      expect((await h.ownFile(author, row.id)).status).toBe(404);
    }
    const counted = await h.app.get(SwipeFlashLifeService).mine(author.id);
    expect(counted.items).toHaveLength(2);
  });

  it('leaves them out of the team lists and every decision about a Flash', async () => {
    const author = await h.member();
    const admin = await h.member({ role: 'ADMIN' });
    const waiting = await h.flash(author, { status: 'PROCESSING', kind: 'VIDEO', file: false });
    for (const status of ['new', 'hidden', 'held']) {
      const list = await request(h.server())
        .get(`/v1/admin/swipe/flashes?status=${status}`)
        .set(admin.auth);
      expect(list.body.items.map((one: { id: string }) => one.id)).not.toContain(waiting.id);
    }
    for (const action of ['reviewed', 'hide', 'restore', 'remove', 'release', 'preserve']) {
      const res = await request(h.server())
        .post(`/v1/admin/swipe/flashes/${waiting.id}/${action}`)
        .set(admin.auth)
        .send({ reason: 'test', on: true });
      expect([action, res.status]).toEqual([action, 404]);
    }
    const after = await prisma.swipeFlash.findUniqueOrThrow({ where: { id: waiting.id } });
    expect([after.status, after.reviewedAt]).toEqual(['PROCESSING', null]);
  });

  it('counts the cover of a Flash video as a file in use', async () => {
    const author = await h.member();
    const cover = await h.storage.write(Buffer.from('cover'));
    const stray = await h.storage.write(Buffer.from('stray'));
    await h.flash(author, { kind: 'VIDEO', posterKey: cover });
    const removed = await h.app
      .get(SwipeFlashLifeService)
      .sweepOrphans(new Date(Date.now() + 3 * HOUR));
    expect(removed).toBe(1);
    expect(await h.storage.size(cover)).toBeDefined();
    expect(await h.storage.size(stray)).toBeUndefined();
  });
});
