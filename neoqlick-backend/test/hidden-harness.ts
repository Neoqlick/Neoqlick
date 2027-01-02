import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import type { SwipePhoto, SwipePhotoStatus } from '../src/generated/prisma/client.js';
import { hashDistance, processImage } from '../src/modules/swipe/swipe-image.js';
import { newRef } from '../src/modules/swipe/swipe.service.js';
import { boot, type Harness, type Person } from './votes-harness.js';

export type { Harness, Person };

/** A JPEG with a pattern of its own (`seed`), so each one hashes differently. */
export async function jpeg(seed: number): Promise<Buffer> {
  // Neither 3:4 nor 9:16 on purpose: every upload is really cropped (a photo to 600x800, a Flash to
  // 450x800, both centred). The pattern is a 64x48 picture, enlarged, so the hashes of different
  // seeds stay as far apart as they were.
  const width = 1000;
  const height = 800;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const gx = Math.floor((x * 64) / width);
      const gy = Math.floor((y * 48) / height);
      const v = ((gx * (seed + 3)) ^ (gy * (seed * 7 + 1))) & 0xff;
      pixels[i] = v;
      pixels[i + 1] = (v * seed) & 0xff;
      pixels[i + 2] = 255 - v;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer();
}

/** The hash the API takes for this image (what an uploaded copy of it is compared by). */
export async function hashOf(seed: number): Promise<string> {
  return (await processImage(await jpeg(seed)))!.hash;
}

export interface Image {
  seed: number;
  hash: string;
}

/** `count` images whose hashes are all far apart (more than 12 bits), so none is another's copy. */
export async function imagePool(count: number): Promise<Image[]> {
  const pool: Image[] = [];
  for (let seed = 1; pool.length < count && seed < 2000; seed += 1) {
    const hash = await hashOf(seed);
    if (pool.every((one) => hashDistance(one.hash, hash) > 12)) pool.push({ seed, hash });
  }
  if (pool.length < count) throw new Error(`only ${pool.length} distinct images`);
  return pool;
}

export type State = 'PENDING' | 'LIVE' | 'HIDDEN_CASE' | 'HIDDEN_TEAM' | 'REJECTED' | 'KEPT';
export const STATES: State[] = [
  'PENDING',
  'LIVE',
  'HIDDEN_CASE',
  'HIDDEN_TEAM',
  'REJECTED',
  'KEPT',
];

/** The harness of the "what is hidden stays hidden" specs, with the helpers that build each state. */
export async function bootHidden() {
  const h = await boot();
  const startedAt = new Date();
  // The machine running the tests may be short of disk: the upload's guard has its own test.
  vi.spyOn(h.app.get(AppConfigService), 'disk', 'get').mockReturnValue({
    lowBytes: 0,
    minBytes: 0,
  });
  const admin = await h.member('Admin', { role: 'ADMIN' });
  // The removal requests of this run, deleted at the end: an open one would refuse images for the next.
  const victim = `victim-${randomUUID().slice(0, 8)}@example.com`;
  const server = h.server;

  /** A photo row, with a real file unless `file: false` (a rejected photo has none). */
  async function mk(
    ownerId: string,
    options: {
      status?: SwipePhotoStatus;
      hash?: string;
      reviewed?: boolean;
      file?: boolean;
      inAlbum?: boolean;
      hiddenByTeam?: boolean;
      deletedAt?: Date;
      /** The owner deleted it while it was LIVE (the column of the one refused-image rule). */
      deletedLive?: boolean;
      createdAt?: Date;
    } = {},
  ): Promise<SwipePhoto> {
    const id = randomUUID();
    const storageKey =
      options.file === false ? `e2e-hidden/${id}` : await h.storage.write(Buffer.from(`x${id}`));
    return h.prisma.swipePhoto.create({
      data: {
        id,
        ref: newRef(),
        ownerId,
        storageKey,
        width: 10,
        height: 10,
        hash: options.hash ?? '0000000000000000',
        status: options.status ?? 'LIVE',
        reviewedAt: options.reviewed === false ? null : new Date(),
        inAlbum: options.inAlbum ?? false,
        hiddenByTeam: options.hiddenByTeam ?? false,
        deletedAt: options.deletedAt ?? null,
        deletedLive: options.deletedLive ?? false,
        ...(options.createdAt ? { createdAt: options.createdAt } : {}),
      },
    });
  }

  const adm = (path: string, body?: object) =>
    request(server()).post(`/v1/admin/swipe/${path}`).set(admin.auth).send(body);

  const report = (who: Person, photoId: string, reason: string) =>
    request(server()).post('/v1/swipe/reports').set(who.auth).send({ photoId, reason });

  const ownerDelete = (owner: Person, photoId: string) =>
    request(server()).delete(`/v1/swipe/photos/${photoId}`).set(owner.auth);

  const move = (owner: Person, photoId: string, album: boolean) =>
    request(server()).patch(`/v1/swipe/photos/${photoId}`).set(owner.auth).send({ album });

  /** What the public removal form does (its route is throttled): no account. */
  async function takedown(ref: string, reason = 'MINOR'): Promise<string> {
    const { id } = await h.swipe.takedown({
      email: victim,
      photoRef: ref,
      reason: reason as 'MINOR',
      details: 'This is me and I never agreed to it.',
      locale: 'en',
    } as Parameters<typeof h.swipe.takedown>[0]);
    return id;
  }

  async function look(photoId: string) {
    const row = await h.prisma.swipePhoto.findUnique({ where: { id: photoId } });
    if (!row) return null;
    return {
      status: row.status,
      hiddenByTeam: row.hiddenByTeam,
      kept: row.deletedAt !== null,
      file: (await h.storage.size(row.storageKey!)) !== undefined,
      reviewed: row.reviewedAt !== null,
    };
  }

  const openCase = (photoId: string, reason?: 'MINOR') =>
    h.prisma.swipeReport.findFirstOrThrow({
      where: { photoId, status: 'OPEN', ...(reason ? { reason } : {}) },
      orderBy: { createdAt: 'asc' },
    });

  /**
   * A photo in the state, owned by `owner`, with a case open about it when `withCase` (a photo
   * HIDDEN by a case always has one). `reporter` makes the reports. `reviewed: false` is a photo
   * nobody approved.
   */
  async function build(
    state: State,
    owner: Person,
    reporter: Person,
    options: { withCase?: boolean; hash?: string; reviewed?: boolean; reason?: string } = {},
  ): Promise<SwipePhoto> {
    const { withCase = false, hash, reviewed, reason = 'MINOR' } = options;
    const hideByCase = async () => {
      const photo = await mk(owner.id, { hash, reviewed });
      await report(reporter, photo.id, reason).expect(204);
      return photo;
    };
    const hideByTeam = async () => {
      const photo = await mk(owner.id, { hash, reviewed: reviewed ?? true });
      await adm(`photos/${photo.id}/hide`).expect(204);
      if (withCase) await report(reporter, photo.id, 'SPAM').expect(204);
      return photo;
    };
    switch (state) {
      case 'PENDING':
      case 'LIVE': {
        const photo = await mk(owner.id, { status: state, hash, reviewed });
        if (withCase) await report(reporter, photo.id, 'SPAM').expect(204);
        return photo;
      }
      case 'HIDDEN_CASE':
        return hideByCase();
      case 'HIDDEN_TEAM':
        return hideByTeam();
      case 'REJECTED': {
        const photo = await mk(owner.id, { status: 'REJECTED', hash, file: false });
        if (withCase) {
          await h.prisma.swipeReport.create({
            data: {
              reporterId: reporter.id,
              reportedId: owner.id,
              photoId: photo.id,
              reason: 'SPAM',
            },
          });
        }
        return photo;
      }
      case 'KEPT': {
        const photo = withCase ? await hideByCase() : await hideByTeam();
        await ownerDelete(owner, photo.id).expect(204);
        return photo;
      }
    }
  }

  async function people(label: string) {
    return { owner: await h.member(`${label}o`), reporter: await h.member(`${label}r`) };
  }

  /** A member who may upload: entered, with a nickname and an approved verification. */
  async function uploader(label: string): Promise<Person> {
    const who = await h.member(label);
    await h.prisma.adultVerification.create({
      data: { userId: who.id, status: 'APPROVED', sourceApp: 'SWIPE', decidedAt: new Date() },
    });
    return who;
  }

  return {
    ...h,
    admin,
    mk,
    adm,
    report,
    ownerDelete,
    move,
    takedown,
    look,
    openCase,
    build,
    people,
    uploader,
    close: async () => {
      await h.prisma.swipeTakedown.deleteMany({ where: { email: victim } });
      // Images blocked by this run would refuse other specs' images.
      await h.prisma.swipeBlockedHash.deleteMany({ where: { createdAt: { gte: startedAt } } });
      // The people of this run go with their photos: PENDING ones left behind would fill the team's queue.
      await h.prisma.user.deleteMany({
        where: { email: { startsWith: 'e2e-votes-' }, createdAt: { gte: startedAt } },
      });
      await h.close();
    },
  };
}

export type Hidden = Awaited<ReturnType<typeof bootHidden>>;
