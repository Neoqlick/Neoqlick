import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { SwipePhotoRepository } from '../src/modules/swipe/swipe-photo.repository.js';
import { SwipeService } from '../src/modules/swipe/swipe.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
/** Nicknames are account usernames now: unique, lower-case, so each run gets its own. */
const nick = (name: string) => `${name.toLowerCase()}_${tag}`;

type Person = { id: string; auth: { Authorization: string } };

/** A JPEG with a pattern of its own (`seed`), so each one hashes differently. */
async function jpeg(seed: number): Promise<Buffer> {
  const width = 64;
  const height = 48;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const v = ((x * (seed + 3)) ^ (y * (seed * 7 + 1))) & 0xff;
      pixels[i] = v;
      pixels[i + 1] = (v * seed) & 0xff;
      pixels[i + 2] = 255 - v;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: 'secret-camera' } } })
    .toBuffer();
}

describe('Swipe (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let ana: Person;
  let bea: Person;
  let carla: Person;
  const sent: MailMessage[] = [];

  const server = () => app.getHttpServer();

  /** A complete account: the apps read the name and the age from it (architecture 5.5). */
  async function person(
    name: string,
    role: Role = Role.CLIENT,
    extra: { birthYear?: number | null; username?: string | null } = {},
  ): Promise<Person> {
    const email = `e2e-swipe-${name.toLowerCase()}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name,
        role,
        passwordHash: 'x',
        username: nick(name),
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        ...extra,
      },
    });
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name, role });
    return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
  }

  const onboard = (who: Person) =>
    request(server()).put('/v1/swipe/me').set(who.auth).send({
      acceptTerms: true,
      consentSpecialData: true,
      termsVersion: SWIPE_TERMS_VERSION,
    });

  const upload = async (who: Person, path: string, seed: number, status: number) =>
    request(server())
      .post(path)
      .set(who.auth)
      .field('consent', 'true')
      .attach('file', await jpeg(seed), 'photo.jpg')
      .expect(status);

  /** Onboarded, with a nickname and an approved verification photo. */
  async function uploader(who: Person, gender: string, seed: number) {
    await onboard(who).expect(200);
    await request(server())
      .put('/v1/swipe/profile')
      .set(who.auth)
      .send({ gender, seeking: [], interests: ['flirting'] })
      .expect(200);
    await upload(who, '/v1/swipe/verification', seed, 201);
    await request(server())
      .post(`/v1/admin/swipe/verifications/${who.id}`)
      .set(admin.auth)
      .send({ approve: true })
      .expect(204);
  }

  /** Uploads a photo and publishes it; returns its id and reference. */
  async function livePhoto(who: Person, seed: number): Promise<{ id: string; ref: string }> {
    const res = await upload(who, '/v1/swipe/photos', seed, 201);
    await request(server())
      .post(`/v1/admin/swipe/photos/${res.body.id}/approve`)
      .set(admin.auth)
      .expect(204);
    return { id: res.body.id, ref: res.body.ref };
  }

  const liveMails = () =>
    sent.filter((mail) => mail.subject === 'Your photo is live — Swipe').length;

  const photoStatus = async (id: string) =>
    (await prisma.swipePhoto.findUnique({ where: { id } }))?.status;

  /** What the public removal form does (its route is throttled to 5 a minute): no account. */
  async function removalRequest(ref: string, reason = 'NON_CONSENSUAL'): Promise<string> {
    const { id } = await app.get(SwipeService).takedown({
      email: `victim-${tag}@example.com`,
      photoRef: ref,
      reason: reason as 'NON_CONSENSUAL',
      details: 'This is me and I never agreed to it.',
      locale: 'en',
    } as Parameters<SwipeService['takedown']>[0]);
    return id;
  }

  const closeRequest = (id: string) =>
    request(server())
      .post(`/v1/admin/swipe/takedowns/${id}`)
      .set(admin.auth)
      .send({ remove: false, response: 'Not for us.' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    // The machine running the tests may be short of disk: the upload's guard has its own test.
    vi.spyOn(app.get(AppConfigService), 'disk', 'get').mockReturnValue({
      lowBytes: 0,
      minBytes: 0,
    });
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async (message) => {
      sent.push(message);
    });
    admin = await person('Admin', Role.ADMIN);
    ana = await person('Ana');
    bea = await person('Bea');
    carla = await person('Carla');
    await uploader(ana, 'WOMAN', 1);
    await uploader(bea, 'WOMAN', 2);
  });

  beforeEach(() => {
    sent.length = 0;
  });

  afterAll(async () => {
    if (prisma) {
      // Images this run blocked would refuse the next run's identical test images.
      const photos = await prisma.swipePhoto.findMany({
        where: { owner: { email: { contains: `-${tag}@neoqlick.test` } } },
        select: { hash: true },
      });
      await prisma.swipeBlockedHash.deleteMany({
        where: { hash: { in: photos.map((item) => item.hash) } },
      });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  it('asks for 18+ and the current rules before anything else', async () => {
    await request(server()).get('/v1/swipe/deck').set(carla.auth).expect(409);
    // An account without its age or a name can't enter: 409 with a code the website acts on.
    const bare = await person('Bare', Role.CLIENT, { birthYear: null, username: null });
    const incomplete = await onboard(bare).expect(409);
    expect(incomplete.body).toMatchObject({ code: 'ACCOUNT_INCOMPLETE' });
    expect(await prisma.swipeProfile.findUnique({ where: { userId: bare.id } })).toBeNull();
    const old = await request(server()).put('/v1/swipe/me').set(carla.auth).send({
      acceptTerms: true,
      consentSpecialData: true,
      termsVersion: '2000-01-01',
    });
    expect(old.status).toBe(409);
    const ok = await onboard(carla).expect(200);
    expect(ok.body).toMatchObject({ onboarded: true, allowed: true, canUpload: false });
    // The profile starts from the account: its name and its year.
    expect(ok.body.profile).toMatchObject({ nickname: nick('Carla'), birthYear: 1990 });
  });

  it('only lets verified people upload, and re-encodes without metadata', async () => {
    await upload(carla, '/v1/swipe/photos', 9, 403);
    // A file that isn't an image.
    await request(server())
      .put('/v1/swipe/profile')
      .set(carla.auth)
      .send({ gender: 'WOMAN', seeking: ['MAN'], interests: [] })
      .expect(200);
    await request(server())
      .post('/v1/swipe/verification')
      .set(carla.auth)
      .field('consent', 'true')
      .attach('file', Buffer.from('<svg/>'), 'x.svg')
      .expect(400);

    const res = await upload(ana, '/v1/swipe/photos', 3, 201);
    expect(res.body).toMatchObject({ status: 'PENDING', likes: 0 });
    expect(res.body.ref).toMatch(/^[A-Z2-9]{8}$/);

    const file = await request(server())
      .get(`/v1/swipe/photos/${res.body.id}/file`)
      .set(ana.auth)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(file.headers['content-type']).toBe('image/webp');
    expect(file.headers['cache-control']).toContain('private');
    const meta = await sharp(file.body as Buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();

    // Pending: nobody else sees it.
    await request(server()).get(`/v1/swipe/photos/${res.body.id}/file`).set(bea.auth).expect(404);
    await request(server()).delete(`/v1/swipe/photos/${res.body.id}`).set(ana.auth).expect(204);
  });

  it('shows live photos, matches two people who like each other, and lets them chat', async () => {
    const anaPhoto = await livePhoto(ana, 4);
    const beaPhoto = await livePhoto(bea, 5);

    const deck = await request(server()).get('/v1/swipe/deck').set(bea.auth).expect(200);
    expect(deck.body.items.map((card: { id: string }) => card.id)).toContain(anaPhoto.id);
    expect(deck.body.items.map((card: { id: string }) => card.id)).not.toContain(beaPhoto.id);
    expect(deck.body.items[0]).not.toHaveProperty('ownerId');
    // Only verified people can upload, so every card carries the badge.
    expect(deck.body.items.find((card: { id: string }) => card.id === anaPhoto.id)).toMatchObject({
      verified: true,
    });

    // Carla only wants men: no cards from Ana or Bea.
    const carlaDeck = await request(server()).get('/v1/swipe/deck').set(carla.auth).expect(200);
    expect(carlaDeck.body.items).toHaveLength(0);

    await request(server()).get(`/v1/swipe/photos/${anaPhoto.id}/file`).set(bea.auth).expect(200);

    const first = await request(server())
      .post('/v1/swipe/votes')
      .set(bea.auth)
      .send({ photoId: anaPhoto.id, like: true })
      .expect(200);
    expect(first.body.match).toBeNull();
    const second = await request(server())
      .post('/v1/swipe/votes')
      .set(ana.auth)
      .send({ photoId: beaPhoto.id, like: true })
      .expect(200);
    expect(second.body.match).toMatchObject({ nickname: nick('Bea') });
    const matchId = second.body.match.id as string;

    // Ana's private album: reviewed like any photo, never a card, only her matches see it.
    const albumUpload = await request(server())
      .post('/v1/swipe/photos')
      .set(ana.auth)
      .field('consent', 'true')
      .field('album', 'true')
      .attach('file', await jpeg(40), 'photo.jpg')
      .expect(201);
    expect(albumUpload.body).toMatchObject({ status: 'PENDING', inAlbum: true });
    const albumPhoto = albumUpload.body.id as string;
    let album = await request(server())
      .get(`/v1/swipe/matches/${matchId}/album`)
      .set(bea.auth)
      .expect(200);
    expect(album.body.items).toEqual([]);
    await request(server())
      .post(`/v1/admin/swipe/photos/${albumPhoto}/approve`)
      .set(admin.auth)
      .expect(204);
    album = await request(server())
      .get(`/v1/swipe/matches/${matchId}/album`)
      .set(bea.auth)
      .expect(200);
    expect(album.body.items).toEqual([expect.objectContaining({ id: albumPhoto })]);
    await request(server()).get(`/v1/swipe/photos/${albumPhoto}/file`).set(bea.auth).expect(200);
    await request(server()).get(`/v1/swipe/photos/${albumPhoto}/file`).set(carla.auth).expect(404);
    await request(server())
      .post('/v1/swipe/votes')
      .set(bea.auth)
      .send({ photoId: albumPhoto, like: true })
      .expect(404);
    await request(server())
      .get(`/v1/swipe/matches/${matchId}/album`)
      .set(carla.auth)
      .expect((res) => expect([403, 404]).toContain(res.status));
    // Out of the album and back, without a new review.
    const moved = await request(server())
      .patch(`/v1/swipe/photos/${albumPhoto}`)
      .set(ana.auth)
      .send({ album: false })
      .expect(200);
    expect(moved.body).toMatchObject({ status: 'LIVE', inAlbum: false });
    await request(server())
      .patch(`/v1/swipe/photos/${albumPhoto}`)
      .set(ana.auth)
      .send({ album: true })
      .expect(200);
    const withAlbum = await request(server()).get('/v1/swipe/matches').set(bea.auth).expect(200);
    expect(withAlbum.body.items[0].partner).toMatchObject({ albumPhotos: 1, photoId: anaPhoto.id });

    // Voted: no longer in the deck.
    const after = await request(server()).get('/v1/swipe/deck').set(bea.auth).expect(200);
    expect(after.body.items.map((card: { id: string }) => card.id)).not.toContain(anaPhoto.id);

    await request(server())
      .post(`/v1/swipe/matches/${matchId}/messages`)
      .set(ana.auth)
      .send({ text: 'Hola 👋' })
      .expect(201);
    const list = await request(server()).get('/v1/swipe/matches').set(bea.auth).expect(200);
    expect(list.body.items[0]).toMatchObject({
      id: matchId,
      partner: { nickname: nick('Ana'), photoId: anaPhoto.id, verified: true },
      lastMessage: { text: 'Hola 👋', mine: false },
      unread: 1,
    });
    const messages = await request(server())
      .get(`/v1/swipe/matches/${matchId}/messages`)
      .set(bea.auth)
      .expect(200);
    expect(messages.body.items).toEqual([
      expect.objectContaining({ text: 'Hola 👋', mine: false }),
    ]);
    const read = await request(server()).get('/v1/swipe/matches').set(bea.auth).expect(200);
    expect(read.body.items[0].unread).toBe(0);

    // Ana's week: Bea saw and liked her photo, and they matched.
    const stats = await request(server()).get('/v1/swipe/stats').set(ana.auth).expect(200);
    expect(stats.body).toEqual({
      week: { views: 1, likes: 1, loves: 0, matches: 1 },
      previousWeek: { views: 0, likes: 0, loves: 0, matches: 0 },
    });

    // Someone outside the match can't read it.
    await request(server())
      .get(`/v1/swipe/matches/${matchId}/messages`)
      .set(carla.auth)
      .expect(404);

    // Reporting from the chat blocks: the match ends.
    await request(server())
      .post('/v1/swipe/reports')
      .set(bea.auth)
      .send({ matchId, reason: 'HARASSMENT', details: 'Test' })
      .expect(204);
    const gone = await request(server()).get('/v1/swipe/matches').set(bea.auth).expect(200);
    expect(gone.body.items).toHaveLength(0);
    const reports = await request(server())
      .get('/v1/admin/swipe/reports')
      .set(admin.auth)
      .expect(200);
    const report = reports.body.items.find(
      (item: { reported: { id: string } }) => item.reported.id === ana.id,
    );
    expect(report.transcript).toEqual([
      expect.objectContaining({ from: 'reported', text: 'Hola 👋' }),
    ]);
  });

  it('hides a photo reported as a minor at once, and brings it back when dismissed', async () => {
    const dani = await person('Dani');
    await onboard(dani).expect(200);
    const live = await livePhoto(bea, 6);
    await request(server())
      .post('/v1/swipe/reports')
      .set(dani.auth)
      .send({ photoId: live.id, reason: 'MINOR' })
      .expect(204);
    expect(sent.map((mail) => mail.subject)).toContain('Swipe: possible minor reported');
    await request(server()).get(`/v1/swipe/photos/${live.id}/file`).set(ana.auth).expect(404);

    const reports = await request(server())
      .get('/v1/admin/swipe/reports')
      .set(admin.auth)
      .expect(200);
    const report = reports.body.items.find(
      (item: { photo: { id: string } | null }) => item.photo?.id === live.id,
    );
    expect(report.photo.status).toBe('HIDDEN');
    await request(server())
      .post(`/v1/admin/swipe/reports/${report.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    const photo = await prisma.swipePhoto.findUnique({ where: { id: live.id } });
    expect(photo?.status).toBe('LIVE');
  });

  it('takes a photo down from a removal request and refuses the same image again', async () => {
    const live = await livePhoto(ana, 7);
    const res = await request(server())
      .post('/v1/swipe/takedown')
      .send({
        email: `victim-${tag}@example.com`,
        photoRef: live.ref.toLowerCase(),
        reason: 'NON_CONSENSUAL',
        details: 'This is me and I never agreed to it.',
        locale: 'en',
      })
      .expect(200);
    expect(sent.map((mail) => mail.subject)).toEqual(
      expect.arrayContaining([
        'Swipe: removal request',
        'We received your removal request — Swipe',
      ]),
    );
    let photo = await prisma.swipePhoto.findUnique({ where: { id: live.id } });
    expect(photo?.status).toBe('HIDDEN');

    await request(server())
      .post(`/v1/admin/swipe/takedowns/${res.body.id}`)
      .set(admin.auth)
      .send({ remove: true, response: 'Removed.' })
      .expect(204);
    photo = await prisma.swipePhoto.findUnique({ where: { id: live.id } });
    expect(photo?.status).toBe('REJECTED');
    await request(server()).get(`/v1/swipe/photos/${live.id}/file`).set(ana.auth).expect(404);
    expect(sent.map((mail) => mail.subject)).toContain('We removed the photo — Swipe');

    // The same image, uploaded again by anyone.
    await upload(bea, '/v1/swipe/photos', 7, 400);

    // The honeypot pretends.
    await request(server())
      .post('/v1/swipe/takedown')
      .send({ email: 'bot@example.com', reason: 'OTHER', details: 'xxxxxxxxxxxx', website: 'x' })
      .expect(200);
  });

  describe('a hidden photo comes back to what it earned (architecture 6.2)', () => {
    let gina: Person;
    let dani: Person;
    /** A photo nobody has looked at yet. */
    async function pendingPhoto(seed: number): Promise<{ id: string; ref: string }> {
      const res = await upload(gina, '/v1/swipe/photos', seed, 201);
      return { id: res.body.id, ref: res.body.ref };
    }

    beforeAll(async () => {
      gina = await person('Gina');
      dani = await person('Dani2');
      await uploader(gina, 'WOMAN', 20);
      await onboard(dani).expect(200);
    });

    it('closing a removal request about a photo nobody approved sends it back to review', async () => {
      const photo = await pendingPhoto(21);
      const id = await removalRequest(photo.ref);
      expect(await photoStatus(photo.id)).toBe('HIDDEN');
      await closeRequest(id).expect(204);
      expect(await photoStatus(photo.id)).toBe('PENDING');
      expect(liveMails()).toBe(0);
      const queue = await request(server())
        .get('/v1/admin/swipe/photos?status=PENDING')
        .set(admin.auth)
        .expect(200);
      expect(queue.body.items.map((item: { id: string }) => item.id)).toContain(photo.id);
      await request(server()).get(`/v1/swipe/photos/${photo.id}/file`).set(bea.auth).expect(404);

      // Its first approval is the news, as before.
      await request(server())
        .post(`/v1/admin/swipe/photos/${photo.id}/approve`)
        .set(admin.auth)
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('LIVE');
      await vi.waitFor(() => expect(liveMails()).toBe(1));
    });

    it('a photo a person approved comes back LIVE, without the mail', async () => {
      const photo = await livePhoto(gina, 22);
      // The mail of its first approval goes out in the background: wait for it, then start clean.
      await vi.waitFor(() => expect(liveMails()).toBeGreaterThan(0));
      sent.length = 0;
      const id = await removalRequest(photo.ref);
      expect(await photoStatus(photo.id)).toBe('HIDDEN');
      await closeRequest(id).expect(204);
      expect(await photoStatus(photo.id)).toBe('LIVE');
      expect(liveMails()).toBe(0);
    });

    it('approving a hidden photo nobody approved is its first approval', async () => {
      const photo = await pendingPhoto(23);
      await removalRequest(photo.ref);
      // While the request is open the team cannot publish it (architecture 6.2): 409.
      await request(server())
        .post(`/v1/admin/swipe/photos/${photo.id}/approve`)
        .set(admin.auth)
        .expect(409);
      await prisma.swipeTakedown.updateMany({
        where: { photoId: photo.id },
        data: { status: 'CLOSED' },
      });
      sent.length = 0;
      await request(server())
        .post(`/v1/admin/swipe/photos/${photo.id}/approve`)
        .set(admin.auth)
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('LIVE');
      await vi.waitFor(() => expect(liveMails()).toBe(1));
    });

    it('stays hidden while another case is open, then goes where it belongs', async () => {
      const photo = await pendingPhoto(24);
      const first = await removalRequest(photo.ref);
      const second = await removalRequest(photo.ref, 'STOLEN');
      await closeRequest(first).expect(204);
      expect(await photoStatus(photo.id)).toBe('HIDDEN');
      await closeRequest(second).expect(204);
      expect(await photoStatus(photo.id)).toBe('PENDING');
    });

    it('two requests closed at once never publish an unreviewed photo', async () => {
      const photo = await pendingPhoto(25);
      const first = await removalRequest(photo.ref);
      const second = await removalRequest(photo.ref, 'STOLEN');
      await Promise.all([closeRequest(first).expect(204), closeRequest(second).expect(204)]);
      expect(await photoStatus(photo.id)).toBe('PENDING');
    });

    it('a photo that went live without review (before this fix) is never trusted by a report', async () => {
      const photo = await pendingPhoto(26);
      // Live with no review: what the old code could leave behind.
      await prisma.swipePhoto.update({ where: { id: photo.id }, data: { status: 'LIVE' } });
      await request(server())
        .post('/v1/swipe/reports')
        .set(dani.auth)
        .send({ photoId: photo.id, reason: 'MINOR' })
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('HIDDEN');
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { photoId: photo.id } });
      await request(server())
        .post(`/v1/admin/swipe/reports/${report.id}/dismiss`)
        .set(admin.auth)
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('PENDING');

      // A team hide of a live photo nobody approved does not count as an approval either.
      await prisma.swipePhoto.update({ where: { id: photo.id }, data: { status: 'LIVE' } });
      await request(server())
        .post(`/v1/admin/swipe/photos/${photo.id}/hide`)
        .set(admin.auth)
        .expect(204);
      const hidden = await prisma.swipePhoto.findUnique({ where: { id: photo.id } });
      expect(hidden?.status).toBe('HIDDEN');
      expect(hidden?.reviewedAt).toBeNull();
    });

    it('closing a case never revives a photo the team already rejected', async () => {
      const photo = await livePhoto(gina, 29);
      await request(server())
        .post('/v1/swipe/reports')
        .set(dani.auth)
        .send({ photoId: photo.id, reason: 'MINOR' })
        .expect(204);
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { photoId: photo.id } });
      const id = await removalRequest(photo.ref);
      await request(server())
        .post(`/v1/admin/swipe/takedowns/${id}`)
        .set(admin.auth)
        .send({ remove: true, response: 'Removed.' })
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('REJECTED');
      await request(server())
        .post(`/v1/admin/swipe/reports/${report.id}/dismiss`)
        .set(admin.auth)
        .expect(204);
      expect(await photoStatus(photo.id)).toBe('REJECTED');
    });

    it('does not trip over a photo deleted, rejected or published in the meantime', async () => {
      const repository = app.get(SwipePhotoRepository);
      const gone = await pendingPhoto(27);
      await prisma.swipePhoto.delete({ where: { id: gone.id } });
      expect(await repository.hidePhoto(gone.id, null)).toBe(false);

      // Someone looked at a HIDDEN photo; another team member published it before they clicked.
      const photo = await pendingPhoto(28);
      await removalRequest(photo.ref);
      await prisma.swipeTakedown.updateMany({
        where: { photoId: photo.id },
        data: { status: 'CLOSED' },
      });
      const stale = await prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } });
      expect(await repository.publishPhoto(stale, admin.id, new Date())).toBe('published');
      expect(await repository.publishPhoto(stale, admin.id, new Date())).toBe('changed');
      // A hide that arrives after a rejection does not bring the photo back as HIDDEN.
      await prisma.swipePhoto.update({ where: { id: photo.id }, data: { status: 'REJECTED' } });
      expect(await repository.hidePhoto(photo.id, null)).toBe(false);
      expect(await photoStatus(photo.id)).toBe('REJECTED');
    });
  });

  it('suspends and lifts', async () => {
    await request(server())
      .post(`/v1/admin/swipe/users/${carla.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Spam', duration: '24h', category: 'SPAM' })
      .expect(204);
    const me = await request(server()).get('/v1/swipe/me').set(carla.auth).expect(200);
    expect(me.body).toMatchObject({ suspended: true, allowed: false });
    await request(server()).get('/v1/swipe/deck').set(carla.auth).expect(403);
    await request(server())
      .delete(`/v1/admin/swipe/users/${carla.id}/suspension`)
      .set(admin.auth)
      .expect(204);
    await request(server()).get('/v1/swipe/deck').set(carla.auth).expect(200);
  });

  it('filters, loves, undoes, keeps contacts out of new chats and tells people', async () => {
    const eva = await person('Eva', Role.CLIENT, { birthYear: 1995 });
    const fran = await person('Fran');
    await onboard(eva).expect(200);
    await onboard(fran).expect(200);
    await uploader(eva, 'WOMAN', 11);
    await uploader(fran, 'MAN', 12);
    // One verification for the three 18+ apps: the email names none of them (architecture 4.16).
    expect(sent.map((mail) => mail.subject)).toContain("You are verified in Neoqlick's 18+ apps");

    // The profile keeps the sentence, the country and the filters; the year comes from entry.
    const saved = await request(server())
      .put('/v1/swipe/profile')
      .set(fran.auth)
      .send({
        gender: 'MAN',
        seeking: ['WOMAN'],
        interests: [],
        bio: '  Me gusta el mar  ',
        country: 'ES',
        ageMin: 18,
        ageMax: 30,
        blurPhotos: true,
      })
      .expect(200);
    expect(saved.body.profile).toMatchObject({
      bio: 'Me gusta el mar',
      birthYear: 1990,
      country: 'ES',
      ageMax: 30,
      sameCountry: false,
      emailAlerts: true,
      blurPhotos: true,
    });
    expect(saved.body.superLikesLeft).toBe(3);
    await request(server())
      .put('/v1/swipe/profile')
      .set(fran.auth)
      .send({
        nickname: 'someone_else',
        gender: 'MAN',
        seeking: [],
        interests: [],
        birthYear: 2015,
      })
      .expect(200);
    // The age and the name belong to the account: the form can't change them.
    const stillFran = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: fran.id } });
    expect(stillFran).toMatchObject({ nickname: nick('Fran'), birthYear: 1990 });
    await request(server())
      .put('/v1/swipe/profile')
      .set(fran.auth)
      .send({
        gender: 'MAN',
        seeking: ['WOMAN'],
        interests: [],
        bio: 'Me gusta el mar',
        country: 'ES',
        ageMax: 30,
        blurPhotos: true,
      })
      .expect(200);

    sent.length = 0;
    const evaPhoto = await livePhoto(eva, 13);
    const franPhoto = await livePhoto(fran, 14);
    expect(sent.map((mail) => mail.subject)).toContain('Your photo is live — Swipe');

    // Eva is 31: outside Fran's 18–30.
    const narrow = await request(server()).get('/v1/swipe/deck').set(fran.auth).expect(200);
    expect(narrow.body.items.map((card: { id: string }) => card.id)).not.toContain(evaPhoto.id);

    // Eva loves Fran's photo: Fran is told, and Eva's photo comes first for him, marked.
    sent.length = 0;
    const loved = await request(server())
      .post('/v1/swipe/votes')
      .set(eva.auth)
      .send({ photoId: franPhoto.id, like: true, superLike: true })
      .expect(200);
    expect(loved.body.match).toBeNull();
    await vi.waitFor(() =>
      expect(sent.map((mail) => mail.subject)).toContain('Someone loves you — Swipe'),
    );
    const me = await request(server()).get('/v1/swipe/me').set(eva.auth).expect(200);
    expect(me.body.superLikesLeft).toBe(2);
    await request(server())
      .put('/v1/swipe/profile')
      .set(fran.auth)
      .send({ gender: 'MAN', seeking: ['WOMAN'], interests: [] })
      .expect(200);
    const deck = await request(server()).get('/v1/swipe/deck').set(fran.auth).expect(200);
    expect(deck.body.items[0]).toMatchObject({ id: evaPhoto.id, lovesYou: true, bio: null });

    // Fran skips it by mistake and undoes it.
    await request(server())
      .post('/v1/swipe/votes')
      .set(fran.auth)
      .send({ photoId: evaPhoto.id, like: false })
      .expect(200);
    const undone = await request(server()).post('/v1/swipe/votes/undo').set(fran.auth).expect(200);
    expect(undone.body.card).toMatchObject({ id: evaPhoto.id, lovesYou: true });
    await request(server()).post('/v1/swipe/votes/undo').set(fran.auth).expect(404);

    // Now he likes it: a match, which Eva is told about, and which can't be undone.
    sent.length = 0;
    const liked = await request(server())
      .post('/v1/swipe/votes')
      .set(fran.auth)
      .send({ photoId: evaPhoto.id, like: true })
      .expect(200);
    const matchId = liked.body.match.id as string;
    await vi.waitFor(() =>
      expect(sent.map((mail) => mail.subject)).toContain('You have a new match — Swipe'),
    );
    await request(server()).post('/v1/swipe/votes/undo').set(fran.auth).expect(409);

    // No phone numbers or apps until both have written 5 messages.
    const say = (who: Person, text: string, status: number) =>
      request(server())
        .post(`/v1/swipe/matches/${matchId}/messages`)
        .set(who.auth)
        .send({ text })
        .expect(status);
    await say(eva, 'Mi WhatsApp es 612 345 678', 400);
    for (let i = 0; i < 5; i += 1) {
      await say(eva, `Hola ${i}`, 201);
      await say(fran, `Qué tal ${i}`, 201);
    }
    await say(eva, 'Mi WhatsApp es 612 345 678', 201);

    // Fran hasn't read it: one email after 15 minutes, not again until he reads.
    sent.length = 0;
    const swipe = app.get(SwipeService);
    const later = new Date(Date.now() + 20 * 60 * 1000);
    expect(await swipe.emailUnread(later)).toBeGreaterThanOrEqual(1);
    await vi.waitFor(() =>
      expect(sent.map((mail) => mail.subject)).toContain('You have an unread message — Swipe'),
    );
    const again = sent.length;
    await swipe.emailUnread(new Date(later.getTime() + 60_000));
    expect(sent.length).toBe(again);
    const email = sent.find((mail) => mail.subject.startsWith('You have an unread'));
    expect(`${email?.text}`).not.toContain('WhatsApp');
    expect(`${email?.text}`).not.toContain('Eva');

    // Notifications are off without VAPID keys.
    const push = await request(server()).get('/v1/swipe/push').set(fran.auth).expect(200);
    expect(push.body.publicKey).toBeNull();
  });

  it('keeps moderation for admins', async () => {
    await request(server()).get('/v1/admin/swipe/overview').set(ana.auth).expect(403);
    const overview = await request(server())
      .get('/v1/admin/swipe/overview')
      .set(admin.auth)
      .expect(200);
    expect(overview.body.uploaders).toBeGreaterThanOrEqual(2);
  });
});
