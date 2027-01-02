import { ConflictException, ForbiddenException } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { bootHidden, imagePool, jpeg, type Hidden, type Image } from './hidden-harness.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const OLD_TERMS = '2026-11-30.1';
const GENERIC = 'You cannot add photos right now';

/**
 * Published at once: the photo is LIVE at once, the verification
 * only gives the badge, content is looked at when it is reported. One test per row of the cases
 * table and per point; the races are in `swipe-at-once-race`.
 */
const batch = (live: number) => ({ live, hidden: 0, storageKeys: [], rejectedOwners: [] });

describe('Swipe: photos published at once (e2e)', () => {
  let h: Hidden;
  let pool: Image[] = [];
  let taken = 0;
  const image = (): Image => pool[taken++]!;

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(60);
  });

  afterAll(async () => {
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: pool.map((one) => one.hash) } },
    });
    await h.close();
  });

  afterEach(async () => {
    h.sent.length = 0;
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: pool.map((one) => one.hash) } },
    });
  });

  const upload = async (who: { id: string }, one: Image, now = new Date()) =>
    h.swipe.uploadPhoto(who.id, await jpeg(one.seed), now);
  /** A photo the previous API left PENDING, with a real file. */
  const old = (ownerId: string, hash: string) => h.mk(ownerId, { status: 'PENDING', hash });
  const me = (who: { auth: object }) =>
    request(h.server())
      .get('/v1/swipe/me')
      .set(who.auth as Record<string, string>);
  const counterOf = (ownerId: string) =>
    h.prisma.swipeProfile.findUniqueOrThrow({
      where: { userId: ownerId },
      select: { uploadsToday: true, uploadsSince: true },
    });
  const updatedAt = async (ownerId: string) =>
    (
      await h.prisma.$queryRaw<
        { at: Date }[]
      >`SELECT updated_at AS at FROM swipe_profiles WHERE user_id = ${ownerId}::uuid`
    )[0]!.at.getTime();

  describe('the cases table: upload', () => {
    const states = ['NONE', 'PENDING', 'REJECTED', 'APPROVED'] as const;
    for (const status of states) {
      it(`verification ${status}: LIVE at once, canUpload true, the card is in the deck`, async () => {
        const country = await h.newCountry();
        const owner = await h.member('av', { country });
        const viewer = await h.member('avv', { country, onlyCountry: true });
        if (status !== 'NONE') {
          await h.prisma.adultVerification.create({
            data: { userId: owner.id, status, sourceApp: 'SWIPE', decidedAt: new Date() },
          });
        }
        expect((await me(owner)).body).toMatchObject({ canUpload: true });
        const photo = await upload(owner, image());
        expect(photo.status).toBe('LIVE');
        expect(await h.look(photo.id)).toMatchObject({ status: 'LIVE', hiddenByTeam: false });
        // Only the badge differs: the deck shows the person either way.
        const card = (await h.deck(viewer)).find((one) => one.nickname === owner.nickname);
        expect(card).toMatchObject({ verified: status === 'APPROVED' });
      });
    }

    it('a verification withdrawn or lost takes only the badge: photos stay', async () => {
      const owner = await h.uploader('aw');
      const photo = await upload(owner, image());
      await h.prisma.adultVerification.update({
        where: { userId: owner.id },
        data: { status: 'NONE' },
      });
      expect(await h.look(photo.id)).toMatchObject({ status: 'LIVE' });
      expect((await me(owner)).body.canUpload).toBe(true);
      await expect(upload(owner, image())).resolves.toMatchObject({ status: 'LIVE' });
    });

    it('no nickname: canUpload false and the generic 403, nothing written', async () => {
      const owner = await h.member('an');
      // The status would give the account's name back to a profile without one: the account has none.
      await h.prisma.user.update({ where: { id: owner.id }, data: { username: null } });
      await h.prisma.swipeProfile.update({ where: { userId: owner.id }, data: { nickname: null } });
      expect((await me(owner)).body.canUpload).toBe(false);
      const before = (await h.storage.list()).length;
      await expect(upload(owner, image())).rejects.toBeInstanceOf(ForbiddenException);
      await expect(upload(owner, image())).rejects.toMatchObject({ message: GENERIC });
      expect((await h.storage.list()).length).toBe(before);
      expect(await h.prisma.swipePhoto.count({ where: { ownerId: owner.id } })).toBe(0);
      // The transaction reads the nickname again, whatever the early read said.
      const direct = await h.photoStore.createPhoto(
        {
          ownerId: owner.id,
          hash: image().hash,
          inAlbum: false,
          data: { ref: 'NONICK01', storageKey: 'e2e-nonick/x', width: 1, height: 1, hash: '0' },
        },
        new Date(),
      );
      expect(direct).toEqual({ kind: 'blocked' });
    });

    it('an open MINOR report about the person: canUpload still true, only the upload says 403, generic', async () => {
      const owner = await h.member('am');
      const reporter = await h.member('amr');
      const now = new Date();
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, reason: 'MINOR', createdAt: now },
      });
      // canUpload never looks at the report: the page still shows the form, and the upload answers.
      expect((await me(owner)).body.canUpload).toBe(true);
      const refused = upload(owner, image(), now);
      await expect(refused).rejects.toMatchObject({ message: GENERIC });
      const http = await request(h.server())
        .post('/v1/swipe/photos')
        .set(owner.auth)
        .field('consent', 'true')
        .attach('file', await jpeg(image().seed), 'photo.jpg');
      expect([http.status, http.body.detail]).toEqual([403, GENERIC]);
      // After the 24 hours of `minorOpenWhere`, with the report still open: accepted.
      await expect(
        upload(owner, image(), new Date(now.getTime() + DAY + HOUR)),
      ).resolves.toMatchObject({ status: 'LIVE' });
    });

    it("the old website, the new API: status is never PENDING in the person's list and canUpload comes without verification", async () => {
      const owner = await h.member('aow');
      await upload(owner, image());
      const list = await request(h.server()).get('/v1/swipe/photos').set(owner.auth).expect(200);
      expect(list.body.items.map((one: { status: string }) => one.status)).toEqual(['LIVE']);
      const status = (await me(owner)).body;
      expect(status).toMatchObject({ canUpload: true, verification: { status: 'NONE' } });
    });
  });

  describe('the old PENDING photos are settled by the job, never by the migration', () => {
    it('not reported: LIVE; again: nothing more happens; other states are not touched', async () => {
      const owner = await h.member('jl');
      const first = await old(owner.id, image().hash);
      const live = await h.mk(owner.id, { status: 'LIVE', hash: image().hash });
      const hidden = await h.mk(owner.id, {
        status: 'HIDDEN',
        hash: image().hash,
        hiddenByTeam: true,
      });
      expect(await h.swipe.settlePendingPhotos()).toBeGreaterThanOrEqual(1);
      expect((await h.look(first.id))?.status).toBe('LIVE');
      expect((await h.look(live.id))?.status).toBe('LIVE');
      expect((await h.look(hidden.id))?.status).toBe('HIDDEN');
      expect((await h.look(first.id))?.hiddenByTeam).toBe(false);
      await h.swipe.settlePendingPhotos();
      expect((await h.look(first.id))?.status).toBe('LIVE');
    });

    it('with an open case that hides: HIDDEN, and closing the case restores it LIVE', async () => {
      const owner = await h.member('jc');
      const reporter = await h.member('jcr');
      const photo = await old(owner.id, image().hash);
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId: photo.id, reason: 'MINOR' },
      });
      await h.swipe.settlePendingPhotos();
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: false });
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });

    it('with an open case that never hid (SPAM): LIVE with the case open, as any live photo', async () => {
      const owner = await h.member('js');
      const reporter = await h.member('jsr');
      const photo = await old(owner.id, image().hash);
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId: photo.id, reason: 'SPAM' },
      });
      await h.swipe.settlePendingPhotos();
      expect((await h.look(photo.id))?.status).toBe('LIVE');
      expect(
        await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
      ).toBe(1);
    });

    it("a copy of an image with an open MINOR case on its owner's other photo: HIDDEN too", async () => {
      const owner = await h.member('jg');
      const reporter = await h.member('jgr');
      const one = image();
      const x = await h.mk(owner.id, { hash: one.hash });
      const copy = await old(owner.id, one.hash);
      // The previous API: the report hid x only (the copy was uploaded after, while it waited).
      await h.report(reporter, x.id, 'MINOR').expect(204);
      await h.prisma.swipePhoto.update({ where: { id: copy.id }, data: { status: 'PENDING' } });
      await h.swipe.settlePendingPhotos();
      expect((await h.look(copy.id))?.status).toBe('HIDDEN');
    });

    it('an image the rules refuse: REJECTED, its file gone, its owner told; a blocked image too', async () => {
      const owner = await h.member('jr');
      const hiddenOne = image();
      const blockedOne = image();
      await h.mk(owner.id, { status: 'HIDDEN', hash: hiddenOne.hash, hiddenByTeam: true });
      await h.prisma.swipeBlockedHash.create({ data: { hash: blockedOne.hash, reason: 'OTHER' } });
      const own = await old(owner.id, hiddenOne.hash);
      const blocked = await old(owner.id, blockedOne.hash);
      const fine = await old(owner.id, image().hash);
      await h.swipe.settlePendingPhotos();
      for (const photo of [own, blocked]) {
        expect(await h.look(photo.id)).toMatchObject({ status: 'REJECTED', file: false });
      }
      expect(await h.look(fine.id)).toMatchObject({ status: 'LIVE', file: true });
      await vi.waitFor(() => {
        const told = h.sent.filter((mail) => mail.to === owner.email);
        expect(told).toHaveLength(2);
        expect(told[0]?.text).toContain('This image was removed from Swipe');
      });
    });

    it('a photo that changed after the job read it is left as the others left it', async () => {
      const owner = await h.member('jx');
      const photo = await old(owner.id, image().hash);
      // The team hid it (and nobody will bring it back by itself) after the job listed it.
      await h.prisma.swipePhoto.update({
        where: { id: photo.id },
        data: { status: 'HIDDEN', hiddenByTeam: true },
      });
      vi.spyOn(h.prisma.swipePhoto, 'findMany').mockResolvedValueOnce([
        { id: photo.id, ownerId: owner.id },
      ] as never);
      await h.swipe.settlePendingPhotos();
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
    });

    it('an old PENDING photo with open case and an image the rules refuse is HIDDEN first (the case decides)', async () => {
      const owner = await h.member('jh');
      const reporter = await h.member('jhr');
      const one = image();
      await h.mk(owner.id, { status: 'HIDDEN', hash: one.hash, hiddenByTeam: true });
      const photo = await old(owner.id, one.hash);
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId: photo.id, reason: 'MINOR' },
      });
      await h.swipe.settlePendingPhotos();
      expect((await h.look(photo.id))?.status).toBe('HIDDEN');
    });

    it('goes on batch after batch until none is left, and stops when a batch settles nothing', async () => {
      const spy = vi
        .spyOn(h.photoStore, 'settlePending')
        .mockResolvedValueOnce(batch(200))
        .mockResolvedValueOnce(batch(3))
        .mockResolvedValueOnce(batch(0));
      expect(await h.swipe.settlePendingPhotos()).toBe(203);
      expect(spy).toHaveBeenCalledTimes(3);
      spy.mockRestore();
    });
  });

  describe('LIVE is the default and the explicit value', () => {
    it('a row inserted without a status (a writer that knows nothing of PENDING) is LIVE', async () => {
      const owner = await h.member('df');
      const id = '00000000-0000-4000-8000-0000000000d1';
      await h.prisma.swipePhoto.deleteMany({ where: { id } });
      await h.prisma
        .$executeRaw`INSERT INTO swipe_photos (id, ref, owner_id, storage_key, width, height, hash)
        VALUES (${id}::uuid, ${`DF${Date.now() % 1e6}`}, ${owner.id}::uuid, ${`e2e-default/${id}`}, 1, 1, '0000000000000000')`;
      expect((await h.look(id))?.status).toBe('LIVE');
    });

    it('the repository publishes a HIDDEN photo only: a stale PENDING one is "changed"', async () => {
      const owner = await h.member('pr');
      const pending = await h.mk(owner.id, { status: 'PENDING' });
      expect(await h.photoStore.publishPhoto(pending, h.admin.id, new Date())).toBe('changed');
      expect((await h.look(pending.id))?.status).toBe('PENDING');
    });
  });

  describe('every restore goes to LIVE', () => {
    it('a closed request on a photo nobody approved, a dismissed MINOR report and a team publish', async () => {
      const owner = await h.member('rs');
      const reporter = await h.member('rsr');
      const photo = await h.build('HIDDEN_CASE', owner, reporter, {
        reviewed: false,
        hash: image().hash,
      });
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toMatchObject({ status: 'LIVE', reviewed: false });
      const second = await h.mk(owner.id, { reviewed: false, hash: image().hash });
      const id = await h.takedown(second.ref, 'OTHER');
      expect((await h.look(second.id))?.status).toBe('HIDDEN');
      await h.adm(`takedowns/${id}`, { remove: false }).expect(204);
      expect((await h.look(second.id))?.status).toBe('LIVE');
    });
  });

  describe('the terms', () => {
    it('is 2026-12-27.1, and the old version cannot be accepted', async () => {
      expect(SWIPE_TERMS_VERSION).toBe('2026-12-27.1');
      const who = await h.member('tv');
      const res = await request(h.server())
        .put('/v1/swipe/me')
        .set(who.auth)
        .send({ acceptTerms: true, consentSpecialData: true, termsVersion: OLD_TERMS });
      expect(res.status).toBe(409);
    });

    it("until they accept again: the gate (HTTP 409) in deck, votes, matches, sending, profile, moving, album, upload; 404 on others' photos", async () => {
      const owner = await h.member('to');
      const photo = await h.mk(owner.id, {});
      const who = await h.member('tw');
      await h.prisma.swipeProfile.update({
        where: { userId: who.id },
        data: { termsVersion: OLD_TERMS },
      });
      const mine = await h.mk(who.id, {});
      const [a, b] = who.id < owner.id ? [who.id, owner.id] : [owner.id, who.id];
      const match = await h.prisma.swipeMatch.create({ data: { userAId: a, userBId: b } });
      const as = (req: request.Test) => req.set(who.auth).then((res) => res.status);
      const s = h.server();
      expect([
        await as(request(s).get('/v1/swipe/deck')),
        await as(request(s).post('/v1/swipe/votes').send({ photoId: photo.id, like: true })),
        await as(request(s).get('/v1/swipe/matches')),
        await as(request(s).post(`/v1/swipe/matches/${match.id}/messages`).send({ text: 'hi' })),
        await as(
          request(s).put('/v1/swipe/profile').send({ gender: 'MAN', seeking: [], interests: [] }),
        ),
        await as(request(s).patch(`/v1/swipe/photos/${mine.id}`).send({ album: true })),
        await as(request(s).get(`/v1/swipe/matches/${match.id}/album`)),
        await as(
          request(s)
            .post('/v1/swipe/photos')
            .field('consent', 'true')
            .attach('file', Buffer.from('x'), 'a.jpg'),
        ),
      ]).toEqual([409, 409, 409, 409, 409, 409, 409, 409]);
      expect(await as(request(s).get(`/v1/swipe/photos/${photo.id}/file`))).toBe(404);
      // Their own photo is still theirs to see.
      expect(await as(request(s).get(`/v1/swipe/photos/${mine.id}/file`))).toBe(200);
    });

    it('a report and a block ask only that the person entered and is not suspended', async () => {
      const owner = await h.member('rb');
      const photo = await h.mk(owner.id, { hash: image().hash });
      const who = await h.member('rbw');
      await h.prisma.swipeProfile.update({
        where: { userId: who.id },
        data: { termsVersion: OLD_TERMS },
      });
      await h.report(who, photo.id, 'SPAM').expect(204);
      expect(await h.prisma.swipeReport.count({ where: { reporterId: who.id } })).toBe(1);
      // A MINOR report from the same person hides the photo as always.
      const second = await h.mk(owner.id, { hash: image().hash });
      await h.report(who, second.id, 'MINOR').expect(204);
      expect((await h.look(second.id))?.status).toBe('HIDDEN');
      // A block through a match.
      const [a, b] = who.id < owner.id ? [who.id, owner.id] : [owner.id, who.id];
      const match = await h.prisma.swipeMatch.create({ data: { userAId: a, userBId: b } });
      await request(h.server())
        .post(`/v1/swipe/matches/${match.id}/block`)
        .set(who.auth)
        .expect(204);
      expect(await h.prisma.swipeBlock.count({ where: { blockerId: who.id } })).toBeGreaterThan(0);
      // Not entered at all: 409. Suspended: 403.
      const never = await h.member('rbn');
      await h.prisma.swipeProfile.delete({ where: { userId: never.id } });
      await h.report(never, photo.id, 'SPAM').expect(409);
      const suspended = await h.member('rbs');
      await h.prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { termsVersion: OLD_TERMS, suspendedAt: new Date(), suspendedUntil: null },
      });
      await h.report(suspended, photo.id, 'SPAM').expect(403);
    });

    it('their photos stay in the deck, and the mail and the push of a love keep arriving', async () => {
      const country = await h.newCountry();
      const owner = await h.member('ds', { country });
      const viewer = await h.member('dsv', { country, onlyCountry: true });
      const photo = await h.mk(owner.id, {});
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { termsVersion: OLD_TERMS },
      });
      expect(await h.inDeck(viewer, owner)).toBe(true);
      h.sent.length = 0;
      h.pushed.length = 0;
      await h.vote(viewer, photo.id, true, true).expect(200);
      await vi.waitFor(() => {
        expect(h.sent.some((mail) => mail.to === owner.email)).toBe(true);
        expect(h.pushed).toContainEqual({ userId: owner.id, kind: 'loved' });
      });
    });
  });

  describe('no count of photos or of uploads', () => {
    it('an upload writes no counter and does not touch updated_at, and a delete gives nothing back', async () => {
      const owner = await h.member('cn');
      const before = await updatedAt(owner.id);
      const first = await upload(owner, image(), new Date());
      expect(await counterOf(owner.id)).toEqual({ uploadsToday: null, uploadsSince: null });
      await h.ownerDelete(owner, first.id).expect(204);
      await upload(owner, image(), new Date());
      expect(await counterOf(owner.id)).toEqual({ uploadsToday: null, uploadsSince: null });
      expect(await updatedAt(owner.id)).toBe(before);
    });

    it('goes past the old 10 public photos, the old 5 album photos and the old 10 uploads a day', async () => {
      const owner = await h.member('ct');
      // Rows straight in for the first ones: 12 public and 7 album, so the upload is the 13th / 8th.
      for (let i = 0; i < 12; i += 1) await h.mk(owner.id, { status: 'LIVE', file: false });
      for (let i = 0; i < 7; i += 1) {
        await h.mk(owner.id, { status: 'LIVE', inAlbum: true, file: false });
      }
      const now = new Date();
      // The old counter, as the version that ran before left it: at the old limit, not read any more.
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { uploadsToday: 10, uploadsSince: new Date(now.getTime() - HOUR) },
      });
      await expect(upload(owner, image(), now)).resolves.toMatchObject({ status: 'LIVE' });
      const album = await h.swipe.uploadPhoto(owner.id, await jpeg(image().seed), now, true);
      expect(album).toMatchObject({ status: 'LIVE', inAlbum: true });
      expect(
        await h.prisma.swipePhoto.count({ where: { ownerId: owner.id, inAlbum: false } }),
      ).toBe(13);
      expect(await h.prisma.swipePhoto.count({ where: { ownerId: owner.id, inAlbum: true } })).toBe(
        8,
      );
    });

    it('moves a photo between the public photos and the album with no room check', async () => {
      const owner = await h.member('cm');
      for (let i = 0; i < 10; i += 1) await h.mk(owner.id, { status: 'LIVE', file: false });
      for (let i = 0; i < 5; i += 1) {
        await h.mk(owner.id, { status: 'LIVE', inAlbum: true, file: false });
      }
      const extra = await h.mk(owner.id, { status: 'LIVE', file: false });
      await request(h.server())
        .patch(`/v1/swipe/photos/${extra.id}`)
        .set(owner.auth)
        .send({ album: true })
        .expect(200);
      expect(
        (await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: extra.id } })).inAlbum,
      ).toBe(true);
    });

    it('the job clears the old counters older than 24 hours and only those, without touching updated_at', async () => {
      const stale = await h.member('cs');
      const fresh = await h.member('cf');
      const now = new Date();
      await h.prisma.swipeProfile.update({
        where: { userId: stale.id },
        data: { uploadsToday: 4, uploadsSince: new Date(now.getTime() - DAY - HOUR) },
      });
      await h.prisma.swipeProfile.update({
        where: { userId: fresh.id },
        data: { uploadsToday: 4, uploadsSince: new Date(now.getTime() - HOUR) },
      });
      const staleStamp = await updatedAt(stale.id);
      const freshStamp = await updatedAt(fresh.id);
      await h.swipe.clearUploadCounters(now);
      expect(await counterOf(stale.id)).toEqual({ uploadsToday: null, uploadsSince: null });
      expect((await counterOf(fresh.id)).uploadsToday).toBe(4);
      expect([await updatedAt(stale.id), await updatedAt(fresh.id)]).toEqual([
        staleStamp,
        freshStamp,
      ]);
    });

    it('is not in the export of the account', async () => {
      const owner = await h.member('ce');
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { uploadsToday: 3, uploadsSince: new Date(Date.now() - HOUR) },
      });
      const res = await request(h.server()).get('/v1/auth/me/export').set(owner.auth).expect(200);
      expect(res.body.swipe.profile).not.toHaveProperty('uploadsToday');
      expect(res.body.swipe.profile).not.toHaveProperty('uploadsSince');
      expect(res.body.swipe.profile).not.toHaveProperty('nowStartedToday');
      expect(res.body.swipe.profile).not.toHaveProperty('nowCountSince');
    });
  });

  describe('the admin and what the team is told', () => {
    it('approve is for a HIDDEN photo only: a LIVE or old PENDING photo is a 409 PHOTO_CHANGED', async () => {
      const owner = await h.member('ap');
      const reporter = await h.member('apr');
      for (const status of ['LIVE', 'PENDING'] as const) {
        const photo = await h.mk(owner.id, { status });
        const res = await h.adm(`photos/${photo.id}/approve`).expect(409);
        expect(res.body.code).toBe('PHOTO_CHANGED');
        expect((await h.look(photo.id))?.status).toBe(status);
      }
      const hidden = await h.build('HIDDEN_TEAM', owner, reporter);
      await h.adm(`photos/${hidden.id}/approve`).expect(204);
      expect((await h.look(hidden.id))?.status).toBe('LIVE');
    });

    it('publishing a HIDDEN photo mails nobody: no photo goes live "by approval" any more', async () => {
      const owner = await h.member('pm');
      const reporter = await h.member('pmr');
      const hidden = await h.build('HIDDEN_TEAM', owner, reporter);
      h.sent.length = 0;
      await h.adm(`photos/${hidden.id}/approve`).expect(204);
      await h.prisma.$queryRaw`SELECT 1`;
      await h.prisma.$queryRaw`SELECT 1`;
      expect(h.sent.filter((mail) => mail.to === owner.email)).toEqual([]);
    });

    it('lists LIVE by default, and the overview says pendingPhotos 0 with a PENDING row there', async () => {
      const owner = await h.member('ov');
      const live = await h.mk(owner.id, { status: 'LIVE' });
      const pending = await h.mk(owner.id, { status: 'PENDING' });
      const list = await request(h.server())
        .get('/v1/admin/swipe/photos')
        .set(h.admin.auth)
        .expect(200);
      const ids = list.body.items.map((one: { id: string }) => one.id);
      expect(ids).toContain(live.id);
      expect(ids).not.toContain(pending.id);
      const overview = await request(h.server())
        .get('/v1/admin/swipe/overview')
        .set(h.admin.auth)
        .expect(200);
      expect(overview.body.pendingPhotos).toBe(0);
      expect(overview.body.livePhotos).toBeGreaterThan(0);
    });

    it('the digest counts reports and requests, not photos, and a new PENDING photo is no news', async () => {
      const counts = await h.repository.digestCounts();
      expect(counts.map(([label]) => label)).toEqual([
        'Reports',
        'Removal requests',
        'Hidden Flashes',
        'Held Flashes',
        'Now lines',
        'Appeals',
        'Held cases',
        'Held Live recordings',
      ]);
      const before = await h.repository.newestPendingAt();
      const owner = await h.member('dg');
      await h.mk(owner.id, { status: 'PENDING' });
      expect(await h.repository.newestPendingAt()).toEqual(before);
    });

    it('a decided removal tells the owner the photo was removed, with the reason', async () => {
      const owner = await h.member('rm');
      const photo = await h.mk(owner.id, {});
      await h.adm(`photos/${photo.id}/reject`, { reason: 'Not allowed here' }).expect(204);
      await vi.waitFor(() => {
        const mail = h.sent.find((one) => one.to === owner.email);
        expect(mail?.text).toContain('Not allowed here');
        expect(mail?.text).toMatch(/We removed one of your photos|Hemos retirado una de tus fotos/);
      });
    });
  });

  describe('the disk', () => {
    it('is checked before the file is written: the generic 403 and nothing on disk', async () => {
      const owner = await h.member('dk');
      vi.spyOn(h.app.get(AppConfigService), 'disk', 'get').mockReturnValue({
        lowBytes: Number.MAX_SAFE_INTEGER,
        minBytes: Number.MAX_SAFE_INTEGER,
      });
      const before = (await h.storage.list()).length;
      await expect(upload(owner, image())).rejects.toMatchObject({ message: GENERIC });
      expect((await h.storage.list()).length).toBe(before);
      // The same spy the harness made, back to a disk with room (its mail and push spies stay).
      vi.spyOn(h.app.get(AppConfigService), 'disk', 'get').mockReturnValue({
        lowBytes: 0,
        minBytes: 0,
      });
    });
  });

  it('an old terms version is a 409 for an upload, not the generic 403', async () => {
    const owner = await h.member('ot');
    await h.prisma.swipeProfile.update({
      where: { userId: owner.id },
      data: { termsVersion: OLD_TERMS },
    });
    await expect(upload(owner, image())).rejects.toBeInstanceOf(ConflictException);
  });
});
