import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { hashDistance } from '../src/modules/swipe/swipe-image.js';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
  type State,
} from './hidden-harness.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The hash with its lowest `bits` bits turned over. */
const flip = (hash: string, bits: number) =>
  (BigInt(`0x${hash}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, '0');

/**
 * Architecture 6.2, "what is hidden stays hidden": the images an upload refuses, what an upload
 * reads again, the copies of a photo, the kept photos and what each account deletion takes.
 */
describe('Swipe: refused images, copies and kept photos (e2e)', () => {
  let h: Hidden;
  /** Images far apart for the hash: each test takes its own, so what one hides never refuses another. */
  let pool: Image[] = [];
  let taken = 0;
  const image = (): Image => pool[taken++]!;
  /** This test's two images. */
  let A!: Image;
  let B!: Image;

  beforeEach(() => {
    A = image();
    B = image();
  });

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(160);
  });

  afterAll(async () => {
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: pool.map((i) => i.hash) } },
    });
    await h.close();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(h.app.get(AppConfigService), 'disk', 'get').mockReturnValue({
      lowBytes: 0,
      minBytes: 0,
    });
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: pool.map((i) => i.hash) } },
    });
  });

  const upload = async (who: Person, seed: number, now = new Date()) =>
    h.swipe.uploadPhoto(who.id, await jpeg(seed), now);

  const files = async () => (await h.storage.list()).length;

  /** Someone's photo of image A is hidden by a case of this reason; a second person uploads A. */
  async function hiddenBy(reason: string) {
    const owner = await h.member('ao');
    const reporter = await h.member('ar');
    const photo = await h.mk(owner.id, { hash: A.hash });
    await h.report(reporter, photo.id, reason).expect(204);
    return { owner, photo, reporter, other: await h.uploader('au') };
  }

  async function trio(reasonOnX: string) {
    const owner = await h.member('cp');
    const reporter = await h.member('cpr');
    const x = await h.mk(owner.id, { hash: A.hash });
    const y = await h.mk(owner.id, { hash: A.hash });
    const z = await h.mk(owner.id, { hash: B.hash });
    const someoneElse = await h.member('cpe');
    // Another person's photo of the same image, cropped a little: 6 bits away is still a copy…
    const w = await h.mk(someoneElse.id, { hash: flip(A.hash, 6) });
    // …and 7 bits away is another image.
    const far = await h.mk(someoneElse.id, { hash: flip(A.hash, 7) });
    await h.report(reporter, x.id, reasonOnX).expect(204);
    return { owner, reporter, x, y, z, w, far, someoneElse };
  }

  it('the images of the pool are not the same image', () => {
    for (const [i, one] of pool.entries()) {
      for (const other of pool.slice(i + 1))
        expect(hashDistance(one.hash, other.hash)).toBeGreaterThan(6);
    }
  });

  describe('the same image uploaded by its owner', () => {
    const accepted: Record<State, boolean> = {
      PENDING: true,
      LIVE: true,
      HIDDEN_CASE: false,
      HIDDEN_TEAM: false,
      REJECTED: false,
      KEPT: false,
    };
    for (const state of [
      'PENDING',
      'LIVE',
      'HIDDEN_CASE',
      'HIDDEN_TEAM',
      'REJECTED',
      'KEPT',
    ] as const) {
      it(`${state}: ${accepted[state] ? 'accepted' : 'refused as a blocked image, with no file left'}`, async () => {
        const owner = await h.uploader('ow');
        const reporter = await h.member('owr');
        await h.build(state, owner, reporter, { hash: A.hash, reason: 'NON_CONSENSUAL' });
        const before = await files();
        const [settled] = await Promise.allSettled([upload(owner, A.seed)]);
        expect(settled?.status).toBe(accepted[state] ? 'fulfilled' : 'rejected');
        const why = settled?.status === 'rejected' ? settled.reason : null;
        expect(why instanceof BadRequestException).toBe(!accepted[state]);
        // A refused image leaves no file behind; an accepted one has exactly its own.
        expect(await files()).toBe(before + (accepted[state] ? 1 : 0));
      });
    }

    it('a different image is accepted', async () => {
      const owner = await h.uploader('ow2');
      await h.mk(owner.id, { status: 'HIDDEN', hash: A.hash });
      await expect(upload(owner, B.seed)).resolves.toMatchObject({ status: 'PENDING' });
    });
  });

  describe('the same image uploaded by another person', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      it(`hidden by an open ${reason} report: refused; after the report is dismissed: accepted`, async () => {
        const { photo, other } = await hiddenBy(reason);
        await expect(upload(other, A.seed)).rejects.toBeInstanceOf(BadRequestException);
        await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
        await expect(upload(other, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
      });
    }

    it('hidden by an open STOLEN report: the victim is accepted, the reported uploader is refused', async () => {
      const { other } = await hiddenBy('STOLEN');
      await expect(upload(other, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
      const uploader = await h.uploader('ao2');
      await h.mk(uploader.id, { status: 'HIDDEN', hash: A.hash });
      await expect(upload(uploader, A.seed)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('hidden by an open removal request of MINOR: refused; of another reason: accepted', async () => {
      const owner = await h.member('ato');
      const photo = await h.mk(owner.id, { hash: A.hash });
      const other = await h.uploader('atu');
      const id = await h.takedown(photo.ref, 'MINOR');
      await expect(upload(other, A.seed)).rejects.toBeInstanceOf(BadRequestException);
      await h.adm(`takedowns/${id}`, { remove: false }).expect(204);
      await expect(upload(other, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
      const second = await h.mk(owner.id, { hash: B.hash });
      await h.takedown(second.ref, 'OTHER');
      await expect(upload(other, B.seed)).resolves.toMatchObject({ status: 'PENDING' });
    });

    it('also when its owner deleted it (kept), until the case is decided', async () => {
      const { owner, photo, other } = await hiddenBy('MINOR');
      await h.ownerDelete(owner, photo.id).expect(204);
      await expect(upload(other, A.seed)).rejects.toBeInstanceOf(BadRequestException);
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      await expect(upload(other, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
    });

    it('after "remove and block" it is refused for ever, for everybody', async () => {
      const { photo, other } = await hiddenBy('MINOR');
      await h
        .adm(`reports/${(await h.openCase(photo.id)).id}/action`, {
          removePhoto: true,
          blockImage: true,
        })
        .expect(204);
      await expect(upload(other, A.seed)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('a photo hidden by the team, rejected, or live is not a reason to refuse another person', async () => {
      const owner = await h.member('ax');
      await h.mk(owner.id, { status: 'HIDDEN', hash: A.hash, hiddenByTeam: true });
      await h.mk(owner.id, { status: 'REJECTED', hash: A.hash, file: false });
      await h.mk(owner.id, { status: 'LIVE', hash: A.hash });
      await expect(upload(await h.uploader('axu'), A.seed)).resolves.toMatchObject({
        status: 'PENDING',
      });
    });
  });

  describe('an upload reads everything again', () => {
    it('an open MINOR report about the uploader: 403 with the neutral text, nothing written; after 24 hours: accepted', async () => {
      const who = await h.uploader('mi');
      const reporter = await h.member('mir');
      const now = new Date();
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: who.id, reason: 'MINOR', createdAt: now },
      });
      const before = await files();
      const refused = upload(who, A.seed, now);
      await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
      await expect(refused).rejects.toMatchObject({ message: 'You cannot add photos right now' });
      expect(await files()).toBe(before);
      expect(await h.prisma.swipePhoto.count({ where: { ownerId: who.id } })).toBe(0);
      await expect(
        upload(who, A.seed, new Date(now.getTime() + DAY + HOUR)),
      ).resolves.toMatchObject({
        status: 'PENDING',
      });
    });

    it('a MINOR report already decided does not stop an upload', async () => {
      const who = await h.uploader('md');
      const reporter = await h.member('mdr');
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: who.id, reason: 'MINOR', status: 'DISMISSED' },
      });
      await expect(upload(who, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
    });

    it('an inactive account, a shared suspension and a full disk answer the same text', async () => {
      const inactive = await h.uploader('in');
      await h.prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });
      const shared = await h.uploader('sh');
      await h.prisma.adultSuspension.create({
        data: {
          userId: shared.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'x',
          until: null,
        },
      });
      const before = await files();
      for (const who of [inactive, shared]) {
        await expect(upload(who, A.seed)).rejects.toMatchObject({
          message: 'You cannot add photos right now',
        });
      }
      const full = await h.uploader('fu');
      vi.spyOn(h.app.get(AppConfigService), 'disk', 'get').mockReturnValue({
        lowBytes: Number.MAX_SAFE_INTEGER,
        minBytes: Number.MAX_SAFE_INTEGER,
      });
      await expect(upload(full, A.seed)).rejects.toMatchObject({
        message: 'You cannot add photos right now',
      });
      expect(await files()).toBe(before);
      expect(await h.prisma.swipePhoto.count({ where: { ownerId: full.id } })).toBe(0);
    });

    it('own suspension, old terms and no verification keep their own answers', async () => {
      const suspended = await h.uploader('su');
      await h.prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      await expect(upload(suspended, A.seed)).rejects.toMatchObject({
        message: 'Your account is suspended',
      });
      const unverified = await h.member('uv');
      await expect(upload(unverified, A.seed)).rejects.toMatchObject({
        message: 'Your verification photo must be approved first',
      });
    });

    it('the room: the eleventh public photo is refused, hidden ones take none', async () => {
      const who = await h.uploader('ro');
      const old = new Date(Date.now() - 3 * DAY);
      for (let i = 0; i < 9; i += 1) {
        await h.mk(who.id, { status: i % 2 ? 'PENDING' : 'LIVE', createdAt: old });
      }
      for (let i = 0; i < 3; i += 1) await h.mk(who.id, { status: 'HIDDEN', createdAt: old });
      await expect(upload(who, A.seed)).resolves.toMatchObject({ status: 'PENDING' });
      await expect(upload(who, B.seed)).rejects.toBeInstanceOf(ConflictException);
    });

    it('the day: eleven uploads in a day are refused, whatever became of them', async () => {
      const who = await h.uploader('da');
      // Ten kept photos of today, hidden or rejected: deleting them gave nothing back.
      for (let i = 0; i < 10; i += 1) {
        await h.mk(
          who.id,
          i % 2
            ? { status: 'REJECTED', file: false, deletedAt: new Date() }
            : { status: 'HIDDEN', deletedAt: new Date() },
        );
      }
      await expect(upload(who, A.seed)).rejects.toMatchObject({ status: 429 });
      // A day later they no longer count.
      await expect(upload(who, A.seed, new Date(Date.now() + DAY + HOUR))).resolves.toMatchObject({
        status: 'PENDING',
      });
    });

    it('a failure of the transaction removes the file it wrote', async () => {
      const who = await h.uploader('fa');
      const before = await files();
      vi.spyOn(h.photoStore, 'createPhoto').mockRejectedValueOnce(new Error('database gone'));
      await expect(upload(who, A.seed)).rejects.toThrow('database gone');
      expect(await files()).toBe(before);
    });

    it('anything that is not an image writes nothing', async () => {
      const who = await h.uploader('ni');
      const before = await files();
      await expect(
        h.swipe.uploadPhoto(who.id, Buffer.from('<svg/>'), new Date()),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(await files()).toBe(before);
    });
  });

  describe('the copies of an image (same owner)', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      it(`${reason} hides the owner's copies with it, never another image or another person's`, async () => {
        const { x, y, z, w } = await trio(reason);
        expect((await h.look(x.id))?.status).toBe('HIDDEN');
        expect((await h.look(y.id))?.status).toBe('HIDDEN');
        expect((await h.look(z.id))?.status).toBe('LIVE');
        expect((await h.look(w.id))?.status).toBe('LIVE');
      });
    }

    it('STOLEN hides only the photo', async () => {
      const { x, y } = await trio('STOLEN');
      expect((await h.look(x.id))?.status).toBe('HIDDEN');
      expect((await h.look(y.id))?.status).toBe('LIVE');
    });

    it('a removal request of MINOR hides the copies, one of another reason does not', async () => {
      const owner = await h.member('cq');
      const x = await h.mk(owner.id, { hash: A.hash });
      const y = await h.mk(owner.id, { hash: A.hash });
      await h.takedown(x.ref, 'MINOR');
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
      const other = await h.member('cq2');
      const a = await h.mk(other.id, { hash: B.hash });
      const b = await h.mk(other.id, { hash: B.hash });
      await h.takedown(a.ref, 'OTHER');
      expect((await h.look(b.id))?.status).toBe('LIVE');
    });

    it('the case lists other people’s copies for the team, with the kept verification photo', async () => {
      const { owner, w, far, someoneElse } = await trio('MINOR');
      await h.prisma.adultVerification.create({
        data: { userId: owner.id, status: 'APPROVED', photoKey: 'verification/x.webp' },
      });
      const list = await request(h.server())
        .get('/v1/admin/swipe/reports?status=OPEN')
        .set(h.admin.auth)
        .expect(200);
      const item = list.body.items.find(
        (entry: { reported: { id: string } }) => entry.reported.id === owner.id,
      );
      // Photos of the same image by other people (an earlier run may have left some in the database).
      expect(item.copies).toContainEqual(
        expect.objectContaining({
          id: w.id,
          owner: expect.objectContaining({ id: someoneElse.id }),
        }),
      );
      expect(item.copies.map((copy: { owner: { id: string } }) => copy.owner.id)).not.toContain(
        owner.id,
      );
      expect(item.copies.map((copy: { id: string }) => copy.id)).not.toContain(far.id);
      expect(item.reported.hasVerificationPhoto).toBe(true);
    });

    it('a removal request lists them too, with the kept verification photo of the owner', async () => {
      const owner = await h.member('cl');
      const x = await h.mk(owner.id, { hash: A.hash });
      const other = await h.member('cl2');
      const w = await h.mk(other.id, { hash: A.hash });
      await h.prisma.adultVerification.create({
        data: { userId: owner.id, status: 'APPROVED', photoKey: 'verification/y.webp' },
      });
      const id = await h.takedown(x.ref, 'NON_CONSENSUAL');
      const list = await request(h.server())
        .get('/v1/admin/swipe/takedowns?status=OPEN')
        .set(h.admin.auth)
        .expect(200);
      const item = list.body.items.find((entry: { id: string }) => entry.id === id);
      expect(item.copies.map((copy: { id: string }) => copy.id)).toContain(w.id);
      expect(item.copies.map((copy: { id: string }) => copy.id)).not.toContain(x.id);
      expect(item.photo.owner.hasVerificationPhoto).toBe(true);
    });

    it('dismissing restores the copies with it, unless a case about them is open', async () => {
      const { x, y, reporter } = await trio('MINOR');
      await h.adm(`reports/${(await h.openCase(x.id)).id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('LIVE');
      expect((await h.look(y.id))?.status).toBe('LIVE');
      // Again, with a case of its own about the copy.
      await h.report(reporter, x.id, 'MINOR').expect(204);
      const second = await h.member('cp2');
      await h.report(second, y.id, 'SPAM').expect(204);
      await h.adm(`reports/${(await h.openCase(x.id)).id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('LIVE');
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
    });

    it('a MINOR case on a copy keeps the original hidden', async () => {
      const { x, y } = await trio('MINOR');
      const second = await h.member('cp3');
      await h.report(second, y.id, 'MINOR').expect(204);
      const [first] = await h.prisma.swipeReport.findMany({
        where: { photoId: x.id, status: 'OPEN' },
      });
      await h.adm(`reports/${first!.id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('HIDDEN');
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
      await h.adm(`reports/${(await h.openCase(y.id)).id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('LIVE');
      expect((await h.look(y.id))?.status).toBe('LIVE');
    });

    it('the team cannot publish a copy while a MINOR case about its image is open', async () => {
      const { x, y } = await trio('MINOR');
      await h.adm(`photos/${y.id}/approve`).expect(409);
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
      await h.adm(`reports/${(await h.openCase(x.id)).id}/action`, { suspend: '24h' }).expect(204);
      // Closed with an action and no removal: both stay hidden, for the team to publish.
      expect(await h.look(y.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      await h.adm(`photos/${y.id}/approve`).expect(204);
    });

    it('removing the original leaves its copies hidden for the team', async () => {
      const { x, y } = await trio('MINOR');
      await h
        .adm(`reports/${(await h.openCase(x.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect((await h.look(x.id))?.status).toBe('REJECTED');
      expect(await h.look(y.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
    });
  });

  describe("an account's deletion", () => {
    for (const state of [
      'PENDING',
      'LIVE',
      'HIDDEN_CASE',
      'HIDDEN_TEAM',
      'REJECTED',
      'KEPT',
    ] as const) {
      it(`the owner's, with a photo ${state}: everything of it goes, its files within the sweep`, async () => {
        const owner = await h.member('ad');
        const reporter = await h.member('adr');
        const photo = await h.build(state, owner, reporter, { withCase: true });
        await h.prisma.user.delete({ where: { id: owner.id } });
        expect(await h.look(photo.id)).toBeNull();
        expect(await h.prisma.swipeReport.count({ where: { photoId: photo.id } })).toBe(0);
        await h.swipe.cleanupFiles(new Date(Date.now() + 2 * HOUR));
        expect(await h.storage.size(photo.storageKey)).toBeUndefined();
      });
    }

    it("the reporter's: their report goes with them; what it hid stays hidden for the team, a kept photo waits for the job", async () => {
      const owner = await h.member('rd');
      const reporter = await h.member('rdr');
      const hidden = await h.build('HIDDEN_CASE', owner, reporter);
      const kept = await h.build('KEPT', owner, reporter, { withCase: true });
      await h.prisma.user.delete({ where: { id: reporter.id } });
      expect(await h.prisma.swipeReport.count({ where: { photoId: hidden.id } })).toBe(0);
      expect(await h.look(hidden.id)).toMatchObject({ status: 'HIDDEN', kept: false });
      expect(await h.look(kept.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
      // Nothing decides a case that no longer exists: the job is what ends the kept one.
      expect(await h.swipe.purgeKeptPhotos(new Date(Date.now() + 31 * DAY))).toBeGreaterThanOrEqual(
        1,
      );
      expect(await h.look(kept.id)).toMatchObject({ status: 'REJECTED', kept: true, file: false });
      expect((await h.look(hidden.id))?.status).toBe('HIDDEN');
    });
  });

  describe('the job of the 30 days', () => {
    it('ends a kept photo older than 30 days: the file goes, the row stays REJECTED with its hash', async () => {
      const owner = await h.uploader('jo');
      const now = new Date();
      const old = await h.mk(owner.id, {
        status: 'HIDDEN',
        hash: A.hash,
        deletedAt: new Date(now.getTime() - 31 * DAY),
      });
      const young = await h.mk(owner.id, {
        status: 'HIDDEN',
        deletedAt: new Date(now.getTime() - 29 * DAY),
      });
      const live = await h.mk(owner.id);
      const hiddenNotDeleted = await h.mk(owner.id, { status: 'HIDDEN' });
      const rejectedKept = await h.mk(owner.id, {
        status: 'REJECTED',
        file: false,
        deletedAt: new Date(now.getTime() - 40 * DAY),
      });
      expect(await h.swipe.purgeKeptPhotos(now)).toBeGreaterThanOrEqual(1);
      expect(await h.look(old.id)).toMatchObject({ status: 'REJECTED', kept: true, file: false });
      for (const untouched of [young, live, hiddenNotDeleted]) {
        expect((await h.look(untouched.id))?.file).toBe(true);
      }
      expect((await h.look(young.id))?.status).toBe('HIDDEN');
      expect((await h.look(live.id))?.status).toBe('LIVE');
      expect((await h.look(hiddenNotDeleted.id))?.status).toBe('HIDDEN');
      expect((await h.look(rejectedKept.id))?.status).toBe('REJECTED');
      // Its owner still cannot upload the image again.
      await expect(upload(owner, A.seed)).rejects.toBeInstanceOf(BadRequestException);
      // Once more: nothing left to do for it.
      expect(await h.swipe.purgeKeptPhotos(now)).toBe(0);
    });

    it('also with a case still open: the case keeps pointing at the row', async () => {
      const owner = await h.member('jc');
      const reporter = await h.member('jcr');
      const photo = await h.build('KEPT', owner, reporter, { withCase: true });
      await h.swipe.purgeKeptPhotos(new Date(Date.now() + 31 * DAY));
      expect(await h.look(photo.id)).toMatchObject({ status: 'REJECTED', kept: true, file: false });
      expect((await h.openCase(photo.id)).photoId).toBe(photo.id);
      // Decided later, with no action: nothing comes back.
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('REJECTED');
    });

    it('a file that cannot be removed leaves a row that is REJECTED, and the sweep takes the file', async () => {
      const owner = await h.member('jf');
      const old = new Date(Date.now() - 31 * DAY);
      const first = await h.mk(owner.id, { status: 'HIDDEN', deletedAt: old, createdAt: old });
      const second = await h.mk(owner.id, { status: 'HIDDEN', deletedAt: old, createdAt: old });
      vi.spyOn(h.storage, 'remove').mockRejectedValueOnce(new Error('disk gone'));
      await h.swipe.purgeKeptPhotos(new Date());
      // Both rows are decided; the file that could not be removed does not stop the other one.
      const looks = [await h.look(first.id), await h.look(second.id)];
      expect(looks.map((look) => look?.status)).toEqual(['REJECTED', 'REJECTED']);
      expect(looks.filter((look) => look?.file)).toHaveLength(1);
      await h.swipe.cleanupFiles(new Date(Date.now() + 2 * HOUR));
      expect((await h.look(first.id))?.file).toBe(false);
      expect((await h.look(second.id))?.file).toBe(false);
    });
  });
});
