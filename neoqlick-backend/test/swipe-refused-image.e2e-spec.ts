import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SwipePhoto, SwipeReportReason } from '../src/generated/prisma/client.js';
import { KEPT_REJECT_REASON } from '../src/modules/swipe/swipe-photo.rules.js';
import { hashDistance } from '../src/modules/swipe/swipe-image.js';
import { SwipeFlashService } from '../src/modules/swipe/swipe-flash.service.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
} from './hidden-harness.js';

/** The hash with its lowest `bits` bits turned over: that many bits away from `hash`. */
const flip = (hash: string, bits: number) =>
  (BigInt(`0x${hash}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, '0');

/** The hash with `count` bits turned over from bit `from` up. */
const flipAt = (hash: string, from: number, count: number) =>
  (BigInt(`0x${hash}`) ^ (((1n << BigInt(count)) - 1n) << BigInt(from)))
    .toString(16)
    .padStart(16, '0');

type Path = 'photo' | 'flash';
const PATHS: Path[] = ['photo', 'flash'];

const both = (answer: 'accepted' | 'refused') => ({ photo: answer, flash: answer });

type FlashStatus = 'LIVE' | 'EXPIRED' | 'HIDDEN' | 'REMOVED' | 'HELD';
type Cause = 'REPORT' | 'TAKEDOWN' | 'TEAM' | 'SUSPENSION' | null;

/**
 * The single rule of the refused image (1.1 and 14.1 of the design): what an upload of a photo and
 * the publishing of a Flash both refuse, cell by cell. Each case is built for the person who uploads
 * and for somebody else, and tried through both doors: the answer must be the same.
 */
describe('Swipe: the one rule of the refused image (e2e)', () => {
  let h: Hidden;
  let flashes: SwipeFlashService;
  let flashStorage: FlashStorage;
  let pool: Image[] = [];
  let taken = 0;
  /**
   * The image of the case being built: every case takes its own (`cast`), so the rows one case
   * leaves behind - a hidden photo with an open case refuses everybody - never decide another.
   */
  let A!: Image;
  const blockedMade: string[] = [];
  const filesBefore = { swipe: new Set<string>(), flash: new Set<string>() };
  const email = `refused-${randomUUID().slice(0, 8)}@example.com`;

  beforeAll(async () => {
    h = await bootHidden();
    flashes = h.app.get(SwipeFlashService);
    flashStorage = h.app.get(FlashStorage);
    pool = await imagePool(220);
    filesBefore.swipe = new Set((await h.storage.list()).map((file) => file.key));
    filesBefore.flash = new Set((await flashStorage.list()).map((file) => file.key));
  });

  afterAll(async () => {
    await h.prisma.swipeTakedown.deleteMany({ where: { email } });
    await h.prisma.swipeBlockedHash.deleteMany({
      where: { hash: { in: [...pool.map((i) => i.hash), ...blockedMade] } },
    });
    // What the uploads of this file wrote is removed: it is not the sweep's to find.
    for (const file of await h.storage.list()) {
      if (!filesBefore.swipe.has(file.key)) await h.storage.remove(file.key);
    }
    for (const file of await flashStorage.list()) {
      if (!filesBefore.flash.has(file.key)) await flashStorage.remove(file.key);
    }
    await h.close();
  });

  it('the images of the pool are not the same image', () => {
    for (const [i, one] of pool.entries()) {
      for (const other of pool.slice(i + 1)) {
        expect(hashDistance(one.hash, other.hash)).toBeGreaterThan(6);
      }
    }
  });

  // ---- Rows and the answer ------------------------------------------------------------------------

  /** Tries the door and says what happened: the refusal is the one 400 of today. */
  async function attempt(
    path: Path,
    who: Person,
    image: Image = A,
  ): Promise<'accepted' | 'refused'> {
    try {
      if (path === 'photo') {
        await h.swipe.uploadPhoto(who.id, await jpeg(image.seed), new Date());
      } else {
        await flashes.publish(who.id, await jpeg(image.seed), {
          consent: 'true',
          ackScreenshots: 'true',
          viewMode: 'WINDOW',
          audience: 'DECK',
        });
      }
      return 'accepted';
    } catch (error) {
      if (error instanceof BadRequestException) return 'refused';
      throw error;
    }
  }

  const flashRow = (
    owner: Person,
    options: { status: FlashStatus; cause?: Cause; hash?: string },
  ) =>
    h.prisma.swipeFlash.create({
      data: {
        ref: `F${randomUUID().replaceAll('-', '').slice(0, 9).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash: options.hash ?? A.hash,
        viewMode: 'WINDOW',
        audience: 'DECK',
        status: options.status,
        hiddenCause: options.cause ?? null,
        expiresAt: new Date(Date.now() + (options.status === 'LIVE' ? 3_600_000 : -3_600_000)),
      },
    });

  type Target = { photo: SwipePhoto } | { flash: { id: string } };
  const aboutOf = (target: Target) =>
    'photo' in target ? { photoId: target.photo.id } : { flashId: target.flash.id };
  const ownerOf = (target: Target, owner: Person) => ({ reportedId: owner.id, ...aboutOf(target) });

  /** An open report or an answered one, made straight in the table (the API would hide things). */
  const reportRow = (
    reporter: Person,
    owner: Person,
    target: Target,
    reason: SwipeReportReason,
    status: 'OPEN' | 'ACTIONED' | 'DISMISSED' = 'OPEN',
  ) =>
    h.prisma.swipeReport.create({
      data: {
        reporterId: reporter.id,
        reason,
        status,
        // Older than the 24 hours an open MINOR report stops the person's uploads (O7).
        createdAt: new Date(Date.now() - 48 * 3_600_000),
        ...ownerOf(target, owner),
      },
    });

  const requestRow = (
    target: Target,
    reason: SwipeReportReason,
    status: 'OPEN' | 'REMOVED' | 'CLOSED' = 'OPEN',
  ) =>
    h.prisma.swipeTakedown.create({
      data: {
        email,
        reason,
        status: status as 'OPEN',
        details: 'This is me and I never agreed to it.',
        ...aboutOf(target),
      },
    });

  /** What the API made about the uploader is older than the 24 hours of O7: only the image rule is tried. */
  const aged = (owner: Person) =>
    h.prisma.swipeReport.updateMany({
      where: { reportedId: owner.id },
      data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
    });

  /** The uploader, somebody else and a reporter, each fresh for the case. */
  async function cast() {
    A = pool[taken]!;
    taken += 1;
    const [me, other, reporter] = [
      await h.uploader('ri-me'),
      await h.uploader('ri-ot'),
      await h.member('ri-rep'),
    ];
    return { me, other, reporter };
  }

  /** The case is built for the uploader and tried on both doors, each with its own people. */
  async function bothDoors(
    build: (c: Awaited<ReturnType<typeof cast>>) => Promise<unknown>,
    who: 'me' | 'other' = 'me',
  ) {
    const answers: Record<Path, string> = { photo: '', flash: '' };
    for (const path of PATHS) {
      const c = await cast();
      await build(c);
      answers[path] = await attempt(path, c[who]);
    }
    return answers;
  }

  /** A LIVE photo with a case of `reason` open, deleted by its owner through the API. */
  async function deletedWith(c: Awaited<ReturnType<typeof cast>>, reason: string, hash = A.hash) {
    const photo = await h.mk(c.me.id, { hash });
    await h.report(c.reporter, photo.id, reason).expect(204);
    await h.ownerDelete(c.me, photo.id).expect(204);
    await aged(c.me);
    return photo;
  }

  /** Blocks the image of the case, or one a few bits from it; the block is removed at the end. */
  const blocked = (hashOf: (hash: string) => string) => async () => {
    const hash = hashOf(A.hash);
    await h.prisma.swipeBlockedHash.create({ data: { hash, reason: 'MINOR' } });
    blockedMade.push(hash);
  };

  /** A photo 3 bits from the upload that its owner deleted while it was LIVE. */
  const keptRow = (owner: Person) =>
    h.mk(owner.id, {
      status: 'HIDDEN',
      hash: flip(A.hash, 3),
      deletedAt: new Date(),
      deletedLive: true,
    });
  /** 6 bits from the kept photo and 9 from the upload: only the group of the kept row reaches it. */
  const groupMember = () => flipAt(flip(A.hash, 3), 40, 6);

  /** The owner's deleted photo (a SPAM case open) with the copies around it, the removal still to come. */
  async function scene() {
    const c = await cast();
    const photo = await deletedWith(c, 'SPAM');
    const stranger = await h.uploader('ri-st');
    return {
      c,
      photo,
      ownCopy: await h.mk(c.me.id, { hash: flip(A.hash, 5) }),
      ownFar: await h.mk(c.me.id, { hash: flip(A.hash, 20) }),
      ownFlash: await flashRow(c.me, { status: 'LIVE', hash: flip(A.hash, 4) }),
      ownFlashFar: await flashRow(c.me, { status: 'LIVE', hash: flip(A.hash, 20) }),
      theirCopy: await h.mk(stranger.id, { hash: A.hash }),
      theirFlash: await flashRow(stranger, { status: 'LIVE', hash: A.hash }),
    };
  }
  type Scene = Awaited<ReturnType<typeof scene>>;

  const flashStatus = async (id: string) =>
    (await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id } })).status;

  const decide = async (s: Scene, body: object) =>
    h.adm(`reports/${(await h.openCase(s.photo.id)).id}/action`, body).expect(204);
  const state = async (s: Scene) => ({
    ownCopy: (await h.look(s.ownCopy.id))?.status,
    ownCopyHeld: (await h.look(s.ownCopy.id))?.hiddenByTeam,
    ownFar: (await h.look(s.ownFar.id))?.status,
    ownFlash: await flashStatus(s.ownFlash.id),
    ownFlashFar: await flashStatus(s.ownFlashFar.id),
    theirCopy: (await h.look(s.theirCopy.id))?.status,
    theirFlash: await flashStatus(s.theirFlash.id),
  });

  // ---- a: a blocked image -------------------------------------------------------------------------

  describe('a: a blocked image refuses everybody, within 6 bits', () => {
    it('the same image, and one 6 bits away: refused for the uploader and for a stranger alike', async () => {
      expect(await bothDoors(blocked((hash) => hash))).toEqual(both('refused'));
      expect(
        await bothDoors(
          blocked((hash) => flip(hash, 6)),
          'other',
        ),
      ).toEqual(both('refused'));
    });

    it('7 bits away is another image: accepted', async () => {
      expect(await bothDoors(blocked((hash) => flip(hash, 7)))).toEqual(both('accepted'));
    });
  });

  // ---- b: the uploader's own, hidden or removed and they can see it -------------------------------

  describe('b: their own hidden or removed image, when they were told or can see it', () => {
    it('photo HIDDEN (by a team hide or by a case) and REJECTED: refused', async () => {
      expect(await bothDoors(({ me }) => h.mk(me.id, { status: 'HIDDEN', hash: A.hash }))).toEqual(
        both('refused'),
      );
      expect(
        await bothDoors(({ me }) =>
          h.mk(me.id, { status: 'HIDDEN', hash: A.hash, hiddenByTeam: true }),
        ),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(({ me }) => h.mk(me.id, { status: 'REJECTED', hash: A.hash, file: false })),
      ).toEqual(both('refused'));
    });

    it('photo LIVE, PENDING or in the album: accepted (nothing was told)', async () => {
      expect(await bothDoors(({ me }) => h.mk(me.id, { status: 'LIVE', hash: A.hash }))).toEqual(
        both('accepted'),
      );
      expect(await bothDoors(({ me }) => h.mk(me.id, { status: 'PENDING', hash: A.hash }))).toEqual(
        both('accepted'),
      );
      expect(
        await bothDoors(({ me }) => h.mk(me.id, { status: 'LIVE', hash: A.hash, inAlbum: true })),
      ).toEqual(both('accepted'));
    });

    for (const status of ['HIDDEN', 'REMOVED'] as const) {
      it(`Flash ${status}: refused`, async () => {
        expect(await bothDoors(({ me }) => flashRow(me, { status, cause: 'REPORT' }))).toEqual(
          both('refused'),
        );
      });
    }

    for (const cause of ['REPORT', 'TAKEDOWN', 'TEAM'] as const) {
      it(`Flash HELD with cause ${cause}, which the author's list shows as HELD: refused`, async () => {
        expect(await bothDoors(({ me }) => flashRow(me, { status: 'HELD', cause }))).toEqual(
          both('refused'),
        );
      });
    }

    for (const cause of ['SUSPENSION', null] as const) {
      it(`Flash HELD with cause ${cause}, which the author's list shows as EXPIRED: accepted`, async () => {
        expect(await bothDoors(({ me }) => flashRow(me, { status: 'HELD', cause }))).toEqual(
          both('accepted'),
        );
      });
    }

    it('Flash LIVE or EXPIRED: accepted', async () => {
      expect(await bothDoors(({ me }) => flashRow(me, { status: 'LIVE' }))).toEqual(
        both('accepted'),
      );
      expect(await bothDoors(({ me }) => flashRow(me, { status: 'EXPIRED' }))).toEqual(
        both('accepted'),
      );
    });

    it('another image of theirs, 7 bits away, is no copy', async () => {
      expect(
        await bothDoors(({ me }) => h.mk(me.id, { status: 'HIDDEN', hash: flip(A.hash, 7) })),
      ).toEqual(both('accepted'));
      expect(
        await bothDoors(({ me }) => h.mk(me.id, { status: 'HIDDEN', hash: flip(A.hash, 6) })),
      ).toEqual(both('refused'));
    });
  });

  // ---- c: their own with an open MINOR or NON_CONSENSUAL case -------------------------------------

  describe('c: their own image with an open MINOR or NON_CONSENSUAL case, whatever its status', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      it(`${reason} report on a photo of theirs that is still LIVE, on a Flash that is LIVE or EXPIRED: refused`, async () => {
        expect(
          await bothDoors(async ({ me, reporter }) => {
            const photo = await h.mk(me.id, { status: 'LIVE', hash: A.hash });
            await reportRow(reporter, me, { photo }, reason);
          }),
        ).toEqual(both('refused'));
        for (const status of ['LIVE', 'EXPIRED'] as const) {
          expect(
            await bothDoors(async ({ me, reporter }) => {
              const flash = await flashRow(me, { status });
              await reportRow(reporter, me, { flash }, reason);
            }),
          ).toEqual(both('refused'));
        }
      });

      it(`${reason} removal request on a Flash of theirs, held by a suspension: refused`, async () => {
        expect(
          await bothDoors(async ({ me }) => {
            const flash = await flashRow(me, { status: 'HELD', cause: 'SUSPENSION' });
            await requestRow({ flash }, reason);
          }),
        ).toEqual(both('refused'));
      });
    }

    it('an own Flash HELD by a suspension: accepted with a HARASSMENT or SPAM case open, refused with a MINOR one', async () => {
      for (const reason of ['HARASSMENT', 'SPAM'] as const) {
        expect(
          await bothDoors(async ({ me, reporter }) => {
            const flash = await flashRow(me, { status: 'HELD', cause: 'SUSPENSION' });
            await reportRow(reporter, me, { flash }, reason);
          }),
        ).toEqual(both('accepted'));
      }
      expect(
        await bothDoors(async ({ me, reporter }) => {
          const flash = await flashRow(me, { status: 'HELD', cause: 'SUSPENSION' });
          await reportRow(reporter, me, { flash }, 'MINOR');
        }),
      ).toEqual(both('refused'));
    });

    it('a case that is closed refuses nothing', async () => {
      expect(
        await bothDoors(async ({ me, reporter }) => {
          const flash = await flashRow(me, { status: 'EXPIRED' });
          await reportRow(reporter, me, { flash }, 'MINOR', 'DISMISSED');
          await requestRow({ flash }, 'NON_CONSENSUAL', 'CLOSED');
        }),
      ).toEqual(both('accepted'));
    });
  });

  // ---- d: anybody's with an open MINOR or NON_CONSENSUAL case -------------------------------------

  describe('d: somebody else`s hidden photo or Flash, in any status, with an open MINOR or NON_CONSENSUAL case', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      it(`a photo HIDDEN by an open ${reason} report refuses everybody; once dismissed it does not`, async () => {
        const answers: string[] = [];
        for (const path of PATHS) {
          const c = await cast();
          const photo = await h.mk(c.other.id, { hash: A.hash });
          await h.report(c.reporter, photo.id, reason).expect(204);
          answers.push(await attempt(path, c.me));
          await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
          answers.push(await attempt(path, c.me));
        }
        expect(answers).toEqual(['refused', 'accepted', 'refused', 'accepted']);
      });
    }

    it('a Flash in any status with an open MINOR report or removal request refuses everybody', async () => {
      for (const status of ['LIVE', 'EXPIRED', 'HIDDEN', 'HELD', 'REMOVED'] as const) {
        expect(
          await bothDoors(async ({ other, reporter }) => {
            const flash = await flashRow(other, { status, cause: 'REPORT' });
            await reportRow(reporter, other, { flash }, 'MINOR');
          }, 'me'),
        ).toEqual(both('refused'));
      }
      expect(
        await bothDoors(async ({ other }) => {
          const flash = await flashRow(other, { status: 'EXPIRED' });
          await requestRow({ flash }, 'NON_CONSENSUAL');
        }),
      ).toEqual(both('refused'));
    });

    it('their photo, hidden by an open STOLEN report: the victim is accepted', async () => {
      expect(
        await bothDoors(async ({ other, reporter }) => {
          const photo = await h.mk(other.id, { hash: A.hash });
          await h.report(reporter, photo.id, 'STOLEN').expect(204);
        }),
      ).toEqual(both('accepted'));
    });

    it('their Flash STOLEN, or hidden, held or removed with no MINOR case: the victim can publish their own photo', async () => {
      expect(
        await bothDoors(async ({ other, reporter }) => {
          const flash = await flashRow(other, { status: 'LIVE' });
          await reportRow(reporter, other, { flash }, 'STOLEN');
        }),
      ).toEqual(both('accepted'));
      for (const status of ['HIDDEN', 'HELD', 'REMOVED'] as const) {
        expect(
          await bothDoors(({ other }) => flashRow(other, { status, cause: 'REPORT' })),
        ).toEqual(both('accepted'));
      }
    });

    it('a photo of theirs that is LIVE with an open case is not hidden: it refuses nobody else', async () => {
      expect(
        await bothDoors(async ({ other, reporter }) => {
          const photo = await h.mk(other.id, { hash: A.hash });
          await reportRow(reporter, other, { photo }, 'MINOR');
        }),
      ).toEqual(both('accepted'));
    });

    it('hidden by the team, rejected or live, with no case: nobody else is refused', async () => {
      expect(
        await bothDoors(async ({ other }) => {
          await h.mk(other.id, { status: 'HIDDEN', hash: A.hash, hiddenByTeam: true });
          await h.mk(other.id, { status: 'REJECTED', hash: A.hash, file: false });
          await h.mk(other.id, { status: 'LIVE', hash: A.hash });
        }),
      ).toEqual(both('accepted'));
    });
  });

  // ---- e: a photo its owner deleted and the team keeps --------------------------------------------

  describe('e: a photo its owner deleted while it was LIVE and the team keeps', () => {
    for (const reason of ['SPAM', 'HARASSMENT', 'ILLEGAL', 'OTHER'] as const) {
      it(`deleted with an open ${reason} report: accepted, and the report, the kept file and its 30 days stay`, async () => {
        const c = await cast();
        const photo = await deletedWith(c, reason);
        expect(
          await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } }),
        ).toMatchObject({ status: 'HIDDEN', deletedLive: true });
        expect(await attempt('photo', c.me)).toBe('accepted');
        expect(await attempt('flash', c.me)).toBe('accepted');
        expect(await h.look(photo.id)).toMatchObject({ kept: true, file: true });
        expect((await h.openCase(photo.id)).reason).toBe(reason);
      });
    }

    it('deleted with an open STOLEN report: refused (it was hidden when it was deleted)', async () => {
      expect(
        await bothDoors(async (c) => {
          await deletedWith(c, 'STOLEN');
        }),
      ).toEqual(both('refused'));
    });

    it('deleted with an open MINOR or NON_CONSENSUAL report: refused', async () => {
      for (const reason of ['MINOR', 'NON_CONSENSUAL']) {
        expect(
          await bothDoors(async (c) => {
            await deletedWith(c, reason);
          }),
        ).toEqual(both('refused'));
      }
    });

    // The four refusals of 14.1.
    it('refusal 1: a copy hidden by the group and then deleted', async () => {
      expect(
        await bothDoors(async (c) => {
          const x = await h.mk(c.me.id, { hash: A.hash });
          const y = await h.mk(c.me.id, { hash: A.hash });
          await h.report(c.reporter, x.id, 'MINOR').expect(204);
          expect((await h.look(y.id))?.status).toBe('HIDDEN');
          await h.ownerDelete(c.me, y.id).expect(204);
          await aged(c.me);
          expect(
            (await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: y.id } })).deletedLive,
          ).toBe(false);
        }),
      ).toEqual(both('refused'));
    });

    it('refusal 2: hidden by a STOLEN report whose reporter left, then deleted', async () => {
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, { hash: A.hash });
          const stranger = await h.member('ri-gone');
          await h.report(stranger, photo.id, 'STOLEN').expect(204);
          await h.prisma.user.delete({ where: { id: stranger.id } });
          expect(await h.prisma.swipeReport.count({ where: { photoId: photo.id } })).toBe(0);
          await h.ownerDelete(c.me, photo.id).expect(204);
        }),
      ).toEqual(both('refused'));
    });

    it('refusal 3: a kept photo whose 30 days are over (REJECTED with the reason of the job)', async () => {
      const c = await cast();
      const photo = await deletedWith(c, 'SPAM');
      expect(await attempt('photo', c.me)).toBe('accepted');
      await h.prisma.swipePhoto.update({
        where: { id: photo.id },
        data: { deletedAt: new Date(Date.now() - 31 * 86_400_000) },
      });
      const keys = await h.photoStore.purgeKept(new Date(Date.now() - 30 * 86_400_000), new Date());
      expect(keys).toContain(photo.storageKey);
      expect(
        await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } }),
      ).toMatchObject({
        status: 'REJECTED',
        rejectReason: 'Kept 30 days after its owner deleted it',
      });
      expect(await attempt('photo', c.me)).toBe('refused');
      expect(await attempt('flash', c.me)).toBe('refused');
    });

    it('refusal 4: a STOLEN and a SPAM report, the STOLEN gone, then deleted', async () => {
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, { hash: A.hash });
          const stolen = await h.member('ri-st');
          await h.report(c.reporter, photo.id, 'SPAM').expect(204);
          await h.report(stolen, photo.id, 'STOLEN').expect(204);
          await h.prisma.user.delete({ where: { id: stolen.id } });
          expect((await h.openCase(photo.id)).reason).toBe('SPAM');
          await h.ownerDelete(c.me, photo.id).expect(204);
        }),
      ).toEqual(both('refused'));
    });

    it('old rows keep refusing: kept before the column existed (deleted_live false), whatever case is open', async () => {
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
          });
          await reportRow(c.reporter, c.me, { photo }, 'SPAM');
          expect(photo.deletedLive).toBe(false);
        }),
      ).toEqual(both('refused'));
    });

    it('a kept row is refused when the team holds it, decided against it, or a case that hides is open', async () => {
      expect(
        await bothDoors(async (c) => {
          await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
            hiddenByTeam: true,
          });
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
          });
          await reportRow(c.reporter, c.me, { photo }, 'SPAM', 'ACTIONED');
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
          });
          await requestRow({ photo }, 'OTHER', 'REMOVED');
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
          });
          await requestRow({ photo }, 'OTHER');
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          const photo = await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
          });
          await reportRow(c.reporter, c.me, { photo }, 'STOLEN');
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          await h.mk(c.me.id, {
            status: 'REJECTED',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
            file: false,
          });
        }),
      ).toEqual(both('refused'));
    });

    it('a kept row is refused while a MINOR or NON_CONSENSUAL case is open on its group, even when the group is far from the upload', async () => {
      // The kept photo is 3 bits from the upload; the group member is 6 bits from the kept photo and
      // 9 from the upload: only the group of the kept row reaches it.
      expect(
        await bothDoors(async (c) => {
          await keptRow(c.me);
          const copy = await h.mk(c.me.id, { status: 'LIVE', hash: groupMember() });
          await reportRow(c.reporter, c.me, { photo: copy }, 'NON_CONSENSUAL');
        }),
      ).toEqual(both('refused'));
      expect(
        await bothDoors(async (c) => {
          await keptRow(c.me);
          const flash = await flashRow(c.me, { status: 'EXPIRED', hash: groupMember() });
          await reportRow(c.reporter, c.me, { flash }, 'MINOR');
        }),
      ).toEqual(both('refused'));
      // The same group member with a case that never hid refuses nothing.
      expect(
        await bothDoors(async (c) => {
          await keptRow(c.me);
          const copy = await h.mk(c.me.id, { status: 'LIVE', hash: groupMember() });
          await reportRow(c.reporter, c.me, { photo: copy }, 'SPAM');
        }),
      ).toEqual(both('accepted'));
    });

    it('every matching row must be fine: a kept one next to a hidden one still refuses', async () => {
      expect(
        await bothDoors(async (c) => {
          await h.mk(c.me.id, {
            status: 'HIDDEN',
            hash: A.hash,
            deletedAt: new Date(),
            deletedLive: true,
          });
          await h.mk(c.me.id, { status: 'HIDDEN', hash: A.hash });
        }),
      ).toEqual(both('refused'));
    });

    it('once the case is closed with no action the kept row is gone and nothing refuses', async () => {
      const c = await cast();
      const photo = await deletedWith(c, 'SPAM');
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toBeNull();
      expect(await attempt('photo', c.me)).toBe('accepted');
    });
  });

  // ---- The export, the migration -------------------------------------------------------------------

  describe('the export of a kept photo', () => {
    it('leaves a deleted_live row out of photosKeptAfterDeletion until it is decided; others stay in', async () => {
      const c = await cast();
      const live = await h.mk(c.me.id, { hash: A.hash });
      await h.report(c.reporter, live.id, 'SPAM').expect(204);
      await h.ownerDelete(c.me, live.id).expect(204);
      const hidden = await h.mk(c.me.id, { hash: flip(A.hash, 20) });
      await h.adm(`photos/${hidden.id}/hide`).expect(204);
      await h.ownerDelete(c.me, hidden.id).expect(204);
      const kept = async () =>
        (
          (await request(h.server()).get('/v1/auth/me/export').set(c.me.auth).expect(200)).body
            .swipe.photosKeptAfterDeletion as { ref: string }[]
        ).map((photo) => photo.ref);
      expect(await kept()).toEqual([hidden.ref]);
      // The team decides: the photo is removed, and then it is told.
      await h
        .adm(`reports/${(await h.openCase(live.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect((await kept()).toSorted()).toEqual([hidden.ref, live.ref].toSorted());
    });

    it('a row that the retention of the 30 days alone rejected is not decided: it stays out', async () => {
      const c = await cast();
      const photo = await deletedWith(c, 'SPAM');
      const kept = async () =>
        (
          (await request(h.server()).get('/v1/auth/me/export').set(c.me.auth).expect(200)).body
            .swipe.photosKeptAfterDeletion as { ref: string }[]
        ).map((one) => one.ref);
      await h.prisma.swipePhoto.update({
        where: { id: photo.id },
        data: { deletedAt: new Date(Date.now() - 31 * 86_400_000) },
      });
      await h.photoStore.purgeKept(new Date(Date.now() - 30 * 86_400_000), new Date());
      expect(
        (await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } })).rejectReason,
      ).toBe(KEPT_REJECT_REASON);
      expect(await kept()).toEqual([]);
      // Then the team decides: it is listed.
      await h
        .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect(await kept()).toEqual([photo.ref]);
    });
  });

  describe('a MINOR or NON_CONSENSUAL case on a photo that the retention rejected, undecided', () => {
    it('keeps refusing everybody', async () => {
      expect(
        await bothDoors(async (c) => {
          const photo = await deletedWith(c, 'NON_CONSENSUAL');
          await h.prisma.swipePhoto.update({
            where: { id: photo.id },
            data: { deletedAt: new Date(Date.now() - 31 * 86_400_000) },
          });
          await h.photoStore.purgeKept(new Date(Date.now() - 30 * 86_400_000), new Date());
          const row = await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } });
          expect(row.status).toBe('REJECTED');
          expect(
            await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
          ).toBe(1);
        }, 'other'),
      ).toEqual(both('refused'));
    });
  });

  describe('the team removes a photo its owner deleted while LIVE, without blocking the image', () => {
    it.each([
      ['in its case', (s: Scene) => decide(s, { removePhoto: true })],
      [
        'by rejecting it',
        (s: Scene) => h.adm(`photos/${s.photo.id}/reject`, { reason: 'No' }).expect(204),
      ],
    ])(
      '%s: hides and holds the owner own copies, within 6 bits, and nobody else',
      async (_, go) => {
        const s = await scene();
        const over = await flashRow(s.c.me, { status: 'LIVE', hash: A.hash });
        await h.prisma.swipeFlash.update({
          where: { id: over.id },
          data: { expiresAt: new Date(Date.now() - 1_000) },
        });
        await go(s);
        // One whose time is over ends by the job: it is never held.
        expect(await flashStatus(over.id)).toBe('LIVE');
        expect(await state(s)).toEqual({
          ownCopy: 'HIDDEN',
          ownCopyHeld: true,
          ownFar: 'LIVE',
          ownFlash: 'HIDDEN',
          ownFlashFar: 'LIVE',
          theirCopy: 'LIVE',
          theirFlash: 'LIVE',
        });
        expect(
          (await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: s.ownFlash.id } }))
            .hiddenCause,
        ).toBe('TEAM');
      },
    );

    it('a decision with no removal, or a dismissal, touches no copy', async () => {
      const kept = await scene();
      await decide(kept, { removePhoto: false });
      const dismissed = await scene();
      await h.adm(`reports/${(await h.openCase(dismissed.photo.id)).id}/dismiss`).expect(204);
      for (const s of [kept, dismissed]) {
        expect(await state(s)).toEqual({
          ownCopy: 'LIVE',
          ownCopyHeld: false,
          ownFar: 'LIVE',
          ownFlash: 'LIVE',
          ownFlashFar: 'LIVE',
          theirCopy: 'LIVE',
          theirFlash: 'LIVE',
        });
      }
    });

    it('a photo that was not LIVE when it was deleted holds no copy when it is removed', async () => {
      const c = await cast();
      const photo = await h.mk(c.me.id, { status: 'HIDDEN', hash: A.hash, deletedAt: new Date() });
      const copy = await h.mk(c.me.id, { hash: flip(A.hash, 5) });
      await reportRow(c.reporter, c.me, { photo }, 'SPAM');
      await h
        .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect((await h.look(copy.id))?.status).toBe('LIVE');
    });
  });

  describe('a refused upload whose file cannot be removed', () => {
    it('answers the same 400: the failure is logged, not turned into a 500', async () => {
      const c = await cast();
      await h.mk(c.me.id, { status: 'HIDDEN', hash: A.hash });
      const spy = vi.spyOn(h.storage, 'remove').mockRejectedValue(new Error('disk gone'));
      try {
        expect(await attempt('photo', c.me)).toBe('refused');
        expect(spy).toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });
});
