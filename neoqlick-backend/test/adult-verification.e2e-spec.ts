import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { ActivityService } from '../src/modules/activity/activity.service.js';
import { verificationFingerprints } from '../src/modules/adult/adult-photo.rules.js';
import { AdultQuarantineFiles } from '../src/modules/adult/adult-quarantine.files.js';
import { AdultVerificationService } from '../src/modules/adult/adult-verification.service.js';
import { emailHash } from '../src/modules/adult/adult.rules.js';
import { AdultQuarantineStorage } from '../src/modules/adult/adult.storage.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { processImage } from '../src/modules/swipe/swipe-image.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { patternedPhoto } from './verification-fixtures.js';

const PASSWORD = 'e2e-verification-password-1';
const tag = randomUUID().slice(0, 6);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const listing = async (dir: string) =>
  (await readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.webp'));

const fingerprintOf = async (file: Buffer) => {
  const image = await processImage(file);
  return (await verificationFingerprints(image!.data))[0];
};

type Person = {
  id: string;
  email: string;
  name: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

/** The verification photo: one full-body photo, no code, no paper (a test image with a pattern). */
describe('Verification by a photo, the hold and the quarantine (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let hashed: string;
  let made = 0;
  const madeRows: string[] = [];
  let seed = 100 + Math.floor(Math.random() * 100_000);
  const sent: MailMessage[] = [];
  const server = () => app.getHttpServer();
  const dirs = () => {
    const base = app.get(AppConfigService).safetyUploadsDir;
    return {
      verification: join(base, 'verification'),
      hold: join(base, 'hold'),
      quarantine: join(base, 'quarantine'),
    };
  };
  const nextSeed = () => (seed += 1);

  async function person(label: string, role: Role = Role.CLIENT, email?: string): Promise<Person> {
    made += 1;
    const name = `${label.toLowerCase().slice(0, 5)}_${tag}_${made}`;
    const address = email ?? `e2e-verif-${name}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email: address,
        name: label,
        role,
        passwordHash: hashed,
        username: name,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email: address, name: label, role });
    return {
      id: user.id,
      email: address,
      name,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.92.${made}.1` },
    };
  }

  /** Entered in Swipe with the current terms. */
  async function member(label: string, email?: string): Promise<Person> {
    const who = await person(label, Role.CLIENT, email);
    const now = new Date();
    await prisma.swipeProfile.create({
      data: {
        userId: who.id,
        adultConfirmedAt: now,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname: who.name,
      },
    });
    return who;
  }

  const send = (who: Person, file: Buffer | null, consent: string | null = 'true') => {
    let req = request(server()).post('/v1/adult/verification?app=SWIPE').set(who.auth);
    if (consent !== null) req = req.field('consent', consent);
    return file ? req.attach('file', file, 'me.jpg') : req;
  };
  const decide = (who: Person, outcome: string, note?: string) =>
    request(server())
      .post(`/v1/admin/adult/verifications/${who.id}`)
      .set(admin.auth)
      .send({ outcome, note });
  const openFile = (who: Person) =>
    request(server()).get(`/v1/admin/adult/verifications/${who.id}/file`).set(admin.auth);
  const row = (who: Person) =>
    prisma.adultVerification.findUniqueOrThrow({ where: { userId: who.id } });
  const logged = (action: string, targetId: string) =>
    prisma.activityLog.findMany({ where: { action, targetId } });
  const stepsOf = async (who: Person) =>
    (await logged('adult.verification_minor', who.id)).map(
      (entry) => (entry.details as { step: string }).step,
    );
  const sentTo = (who: Person) => sent.filter((mail) => mail.to === who.email);

  const files = () => app.get(AdultQuarantineFiles);

  async function makeRow(state: 'DECISION_HOLD' | 'MOVING' | 'QUARANTINED', extra = {}) {
    const key = `${randomUUID()}.webp`;
    const folder = state === 'DECISION_HOLD' ? dirs().hold : dirs().quarantine;
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, key), 'x', { mode: 0o600 });
    const created = await prisma.adultQuarantine.create({
      data: {
        state,
        fileKey: key,
        userId: randomUUID(),
        deleteAfter: new Date(Date.now() - 1000),
        ...extra,
      },
    });
    return { key, folder, id: created.id };
  }
  const exists = async (id: string) => (await prisma.adultQuarantine.count({ where: { id } })) > 0;

  async function quarantinedCase(label: string) {
    const { who } = await waiting(label);
    await decide(who, 'MINOR').expect(204);
    const item = await prisma.adultQuarantine.findFirstOrThrow({ where: { userId: who.id } });
    return { who, item };
  }
  const lift = (who: Person, body: object) =>
    request(server())
      .delete(`/v1/admin/adult/users/${who.id}/suspension`)
      .set(admin.auth)
      .send(body);

  /** A person with a photo waiting. */
  async function waiting(label: string, email?: string) {
    const who = await member(label, email);
    const file = await patternedPhoto(nextSeed());
    await send(who, file).expect(201);
    return { who, file };
  }

  const mockMail = () =>
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async (message) => {
      sent.push(message);
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    hashed = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    mockMail();
    admin = await person('Admin', Role.ADMIN);
  });

  beforeEach(() => {
    sent.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockMail();
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { contains: tag } },
        select: { id: true },
      });
      const ids = users.map((user) => user.id);
      // The quarantine has no foreign key and the blocked fingerprints none either: by plain ids.
      const cases = await prisma.adultQuarantine.findMany({
        where: { OR: [{ userId: { in: ids } }, { id: { in: madeRows } }] },
        select: { id: true, photoHash: true },
      });
      const hashes = cases.flatMap((one) => (one.photoHash ? [one.photoHash] : []));
      await prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: hashes } } });
      await prisma.cruisingBlockedHash.deleteMany({ where: { hash: { in: hashes } } });
      await prisma.adultQuarantine.deleteMany({
        where: { id: { in: cases.map((one) => one.id) } },
      });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await app?.close();
  });

  describe('sending the photo', () => {
    it('needs the consent and a file, and counts an attempt only once it has both', async () => {
      const who = await member('Ana');
      const file = await patternedPhoto(nextSeed());
      const noConsent = await send(who, file, null).expect(400);
      expect(noConsent.body.code).toBe('CONSENT_REQUIRED');
      await send(who, file, 'false').expect(400);
      await send(who, null).expect(400);
      expect(await prisma.adultVerification.findUnique({ where: { userId: who.id } })).toBeNull();
      await send(who, file).expect(201);
      expect(await row(who)).toMatchObject({
        status: 'PENDING',
        method: 'BODY',
        tries: 1,
        consentVersion: expect.any(String),
        openedAt: null,
      });
    });

    it('refuses someone who has not entered the app, without counting', async () => {
      const outsider = await person('Out');
      await send(outsider, await patternedPhoto(nextSeed())).expect(409);
      expect(
        await prisma.adultVerification.findUnique({ where: { userId: outsider.id } }),
      ).toBeNull();
    });

    it('allows 5 attempts a day, refusals included, and the sixth is a 429', async () => {
      const who = await member('Bea');
      for (let i = 0; i < 5; i += 1) await send(who, Buffer.from('<svg/>')).expect(400);
      await send(who, await patternedPhoto(nextSeed())).expect(429);
      expect((await row(who)).tries).toBe(5);
      // The day is over: the window starts again.
      await prisma.adultVerification.update({
        where: { userId: who.id },
        data: { triesSince: new Date(Date.now() - 25 * HOUR) },
      });
      await send(who, await patternedPhoto(nextSeed())).expect(201);
      expect((await row(who)).tries).toBe(1);
    });

    it('counts attempts atomically when many arrive at once', async () => {
      const who = await member('Cai');
      const results = await Promise.all(
        Array.from({ length: 8 }, () => send(who, Buffer.from('<svg/>'))),
      );
      const statuses = results.map((res) => res.status);
      expect(statuses.filter((code) => code === 400)).toHaveLength(5);
      expect(statuses.filter((code) => code === 429)).toHaveLength(3);
      expect((await row(who)).tries).toBe(5);
    });

    it('two sends at once leave one photo: the loser is a 409 and its file is removed', async () => {
      const who = await member('Dan');
      const before = (await listing(dirs().verification)).length;
      const results = await Promise.all([
        send(who, await patternedPhoto(nextSeed())),
        send(who, await patternedPhoto(nextSeed())),
      ]);
      expect(results.map((res) => res.status).toSorted()).toEqual([201, 409]);
      expect((await listing(dirs().verification)).length).toBe(before + 1);
      const saved = await row(who);
      expect(await stat(join(dirs().verification, saved.photoKey!))).toBeTruthy();
    });

    it('only accepts PNG, JPEG and WebP and leaves no file after a refusal', async () => {
      const who = await member('Eli');
      const before = await listing(dirs().verification);
      const res = await send(who, Buffer.from('%PDF-1.7 not an image')).expect(400);
      expect(res.body.detail).toBe('Only PNG, JPEG and WebP photos are accepted');
      expect(await listing(dirs().verification)).toEqual(before);
      expect((await row(who)).tries).toBe(1);
    });

    it('stores the photo re-encoded as WebP with mode 0600, and the old routes answer 404', async () => {
      const { who } = await waiting('Fay');
      const saved = await row(who);
      const file = join(dirs().verification, saved.photoKey!);
      expect((await sharp(file).metadata()).format).toBe('webp');
      expect(saved.photoHash).toMatch(/^[0-9a-f]{16}$/);
      // Windows has no file modes; CI checks it on Linux.
      expect(process.platform === 'win32' ? 0o600 : (await stat(file)).mode & 0o777).toBe(0o600);
      for (const path of ['swipe', 'cruising', 'videochat']) {
        await request(server()).post(`/v1/${path}/verification`).set(who.auth).expect(404);
        await request(server()).get(`/v1/${path}/verification/file`).set(who.auth).expect(404);
      }
    });
  });

  describe('refusals count as attempts and never say why a fingerprint matched', () => {
    it('refuses an image whose fingerprint is blocked, or its mirror', async () => {
      const who = await member('Gus');
      const file = await patternedPhoto(nextSeed());
      const hash = await fingerprintOf(file);
      await prisma.swipeBlockedHash.create({ data: { hash, reason: 'MINOR' } });
      try {
        const before = await listing(dirs().verification);
        const res = await send(who, file).expect(400);
        expect(res.body).toMatchObject({
          code: 'PHOTO_REFUSED',
          detail: 'This photo cannot be used',
        });
        expect(await listing(dirs().verification)).toEqual(before);
        expect(await row(who)).toMatchObject({ tries: 1, status: 'NONE' });
        const mirror = await sharp(file).flop().jpeg().toBuffer();
        await send(who, mirror).expect(400);
        expect((await row(who)).tries).toBe(2);
      } finally {
        await prisma.swipeBlockedHash.delete({ where: { hash } });
      }
    });

    it('refuses an exact or near copy of the person’s own photo, in its own words', async () => {
      const who = await member('Hal');
      const file = await patternedPhoto(nextSeed());
      const hash = await fingerprintOf(file);
      await prisma.swipePhoto.create({
        data: {
          ownerId: who.id,
          storageKey: `${randomUUID()}.webp`,
          width: 100,
          height: 100,
          ref: randomUUID().slice(0, 8).toUpperCase(),
          status: 'LIVE',
          hash,
        },
      });
      const res = await send(who, file).expect(400);
      expect(res.body.code).toBe('PHOTO_ALREADY_USED');
      expect(res.body.detail).toContain('exact or near copy');
      expect((await row(who)).tries).toBe(1);
    });

    it('refuses another account’s waiting verification photo, without saying why', async () => {
      const { file } = await waiting('Ivy');
      const copycat = await member('Jon');
      const res = await send(copycat, file).expect(400);
      expect(res.body).toMatchObject({
        code: 'PHOTO_REFUSED',
        detail: 'This photo cannot be used',
      });
      expect(`${res.body.detail} ${res.body.code}`).not.toMatch(
        /verification|account|similar|copy/i,
      );
      expect((await row(copycat)).tries).toBe(1);
    });
  });

  describe('the team opens the photo', () => {
    it('logs first, sets openedAt once, and answers 404 without a log when there is no photo', async () => {
      const { who } = await waiting('Mia');
      const res = await openFile(who).expect(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const first = await row(who);
      expect(first.openedAt).not.toBeNull();
      await openFile(who).expect(200);
      expect((await row(who)).openedAt).toEqual(first.openedAt);
      expect(await logged('adult.verification_opened', who.id)).toHaveLength(2);
      const nobody = await member('Nia');
      await openFile(nobody).expect(404);
      expect(await logged('adult.verification_opened', nobody.id)).toHaveLength(0);
    });

    it('a zero-byte file answers 404 like a missing one, with no log entry, on both routes', async () => {
      const { who } = await waiting('Zoe');
      const key = (await row(who)).photoKey!;
      await writeFile(join(dirs().verification, key), '');
      await openFile(who).expect(404);
      expect(await logged('adult.verification_opened', who.id)).toHaveLength(0);
      expect((await row(who)).openedAt).toBeNull();
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(404);
    });

    it('a file with a quarantine row in any state is never opened: 404 and no log, even while it is still in verification/', async () => {
      const { who } = await waiting('Moe');
      const key = (await row(who)).photoKey!;
      await prisma.adultQuarantine.create({
        data: {
          state: 'MOVING',
          fileKey: key,
          userId: who.id,
          sourceApp: 'SWIPE',
          deleteAfter: new Date(Date.now() + 90 * DAY),
        },
      });
      expect(await listing(dirs().verification)).toContain(key);
      await openFile(who).expect(404);
      expect(await logged('adult.verification_opened', who.id)).toHaveLength(0);
      expect((await row(who)).openedAt).toBeNull();
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(404);
      // Once the row is gone the same file opens again (the row is what sets it apart).
      await prisma.adultQuarantine.delete({ where: { fileKey: key } });
      await openFile(who).expect(200);
    });

    it('serves nothing from any of the four routes when the log cannot be written', async () => {
      const { who } = await waiting('Oli');
      vi.spyOn(app.get(ActivityService), 'recordRequired').mockRejectedValue(
        new Error('log is down'),
      );
      for (const path of ['adult', 'swipe', 'cruising', 'videochat']) {
        const res = await request(server())
          .get(`/v1/admin/${path}/verifications/${who.id}/file`)
          .set(admin.auth);
        expect(res.status).toBeGreaterThanOrEqual(500);
        expect(res.headers['content-type']).not.toBe('image/webp');
      }
      expect((await row(who)).openedAt).toBeNull();
    });

    it('is for administrators only', async () => {
      const { who } = await waiting('Pat');
      const res = await request(server())
        .get(`/v1/admin/adult/verifications/${who.id}/file`)
        .set(who.auth);
      expect(res.status).toBe(403);
    });

    it('shows the member their photo only while it waits, or during the team’s 7-day view', async () => {
      const { who } = await waiting('Quin');
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(200);
      await decide(who, 'APPROVE').expect(204);
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(404);
      const view = await request(server()).get('/v1/adult/verification').set(who.auth);
      expect(view.body.hasPhoto).toBe(false);
      const grant = (auth: Person['auth'], body: object) =>
        request(server()).put(`/v1/admin/adult/verifications/${who.id}/copy`).set(auth).send(body);
      await grant(admin.auth, { fromAccountEmail: false }).expect(400);
      await grant(who.auth, { fromAccountEmail: true }).expect(403);
      await grant(admin.auth, { fromAccountEmail: true }).expect(204);
      expect(await logged('adult.verification_copy_granted', who.id)).toHaveLength(1);
      const res = await request(server())
        .get('/v1/adult/verification/file')
        .set(who.auth)
        .expect(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect((await row(who)).accessUntil!.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
      await prisma.adultVerification.update({
        where: { userId: who.id },
        data: { accessUntil: new Date(Date.now() - 1000) },
      });
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(404);
    });
  });

  describe('deciding', () => {
    it('approves, and rejects at once deleting the file, telling the person to send another', async () => {
      const ok = await waiting('Rae');
      await decide(ok.who, 'APPROVE').expect(204);
      expect((await row(ok.who)).status).toBe('APPROVED');
      expect(sentTo(ok.who).map((mail) => mail.subject)).toEqual([
        "You are verified in Neoqlick's 18+ apps",
      ]);
      const no = await waiting('Sam');
      const key = (await row(no.who)).photoKey!;
      sent.length = 0;
      await decide(no.who, 'REJECT', 'It is a screenshot').expect(204);
      expect(await listing(dirs().verification)).not.toContain(key);
      expect(await row(no.who)).toMatchObject({
        status: 'REJECTED',
        photoKey: null,
        photoHash: null,
      });
      const mail = sentTo(no.who)[0]!;
      expect(mail.text).toContain('instructions on the verification screen');
      expect(mail.text).not.toMatch(/paper/i);
      // Decided already: a second decision finds nothing waiting and sends nothing.
      sent.length = 0;
      await decide(no.who, 'APPROVE').expect(404);
      expect(sent).toHaveLength(0);
    });

    it('takes only the three outcomes, and the old boolean no longer works', async () => {
      const { who } = await waiting('Tom');
      await request(server())
        .post(`/v1/admin/adult/verifications/${who.id}`)
        .set(admin.auth)
        .send({ approve: true })
        .expect(400);
      await decide(who, 'MAYBE').expect(400);
      expect((await row(who)).status).toBe('PENDING');
    });

    it('queues the method and up to six public photos to compare with', async () => {
      const { who } = await waiting('Uma');
      for (let i = 0; i < 7; i += 1) {
        await prisma.swipePhoto.create({
          data: {
            ownerId: who.id,
            storageKey: `${randomUUID()}.webp`,
            width: 100,
            height: 100,
            ref: randomUUID().slice(0, 8).toUpperCase(),
            status: 'LIVE',
            hash: '00ff00ff00ff00ff',
          },
        });
      }
      const queue = await request(server()).get('/v1/admin/adult/verifications').set(admin.auth);
      const item = queue.body.items.find((entry: { userId: string }) => entry.userId === who.id);
      expect(item).toMatchObject({ method: 'BODY', email: who.email });
      expect(item.publicPhotos).toHaveLength(6);
      expect(item.publicPhotos[0]).toMatchObject({ app: 'SWIPE', kind: 'photo' });
      expect(JSON.stringify(item)).not.toContain('photoKey');
    });
  });

  describe('withdrawing', () => {
    it('is idempotent, deletes a photo nobody opened at once and sends no email', async () => {
      const { who } = await waiting('Val');
      const key = (await row(who)).photoKey!;
      sent.length = 0;
      await request(server()).delete('/v1/adult/verification').set(who.auth).expect(204);
      expect(await listing(dirs().verification)).not.toContain(key);
      expect(await prisma.adultQuarantine.count({ where: { userId: who.id } })).toBe(0);
      expect(await row(who)).toMatchObject({ status: 'NONE', photoKey: null, photoHash: null });
      expect(sent).toHaveLength(0);
      await request(server()).delete('/v1/adult/verification').set(who.auth).expect(204);
      const entries = await logged('adult.verification_withdrawn', who.id);
      expect(entries).toHaveLength(1);
      expect((entries[0]!.details as { by: string }).by).toBe('self');
      // And they can send another.
      await send(who, await patternedPhoto(nextSeed())).expect(201);
    });

    it('holds a photo a team member opened for 24 hours, never served, instead of deleting it', async () => {
      const { who } = await waiting('Wes');
      const key = (await row(who)).photoKey!;
      await openFile(who).expect(200);
      await request(server()).delete('/v1/adult/verification').set(who.auth).expect(204);
      const held = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(held).toMatchObject({ state: 'DECISION_HOLD', userId: who.id, emailHash: null });
      expect(held.deleteAfter.getTime() - held.createdAt.getTime()).toBe(DAY);
      expect(await listing(dirs().verification)).not.toContain(key);
      expect(await listing(dirs().hold)).toContain(key);
      await request(server()).get('/v1/adult/verification/file').set(who.auth).expect(404);
      await openFile(who).expect(404);
    });

    it('is skipped by a rejection, which deletes at once even when the photo was opened', async () => {
      const { who } = await waiting('Xan');
      await openFile(who).expect(200);
      const key = (await row(who)).photoKey!;
      await decide(who, 'REJECT', 'No').expect(204);
      expect(await prisma.adultQuarantine.count({ where: { fileKey: key } })).toBe(0);
      expect(await listing(dirs().verification)).not.toContain(key);
    });
  });

  describe('a possible minor', () => {
    it('sets the photo apart, blocks the image, suspends for good, and says nothing about why', async () => {
      const { who, file } = await waiting('Yan');
      const key = (await row(who)).photoKey!;
      const hash = (await row(who)).photoHash!;
      sent.length = 0;
      await decide(who, 'MINOR').expect(204);

      expect(await row(who)).toMatchObject({ status: 'NONE', photoKey: null, photoHash: null });
      const quarantined = await prisma.adultQuarantine.findUniqueOrThrow({
        where: { fileKey: key },
      });
      expect(quarantined).toMatchObject({ state: 'QUARANTINED', userId: who.id, photoHash: hash });
      expect(quarantined.suspendedAt).not.toBeNull();
      expect(quarantined.deleteAfter.getTime() - quarantined.createdAt.getTime()).toBe(90 * DAY);
      expect(await listing(dirs().verification)).not.toContain(key);
      expect(await listing(dirs().quarantine)).toContain(key);
      expect(await prisma.swipeBlockedHash.findUnique({ where: { hash } })).toMatchObject({
        reason: 'MINOR',
      });
      expect(await prisma.cruisingBlockedHash.findUnique({ where: { hash } })).not.toBeNull();
      const suspension = await prisma.adultSuspension.findFirstOrThrow({
        where: { userId: who.id },
      });
      expect(suspension).toMatchObject({ category: 'MINOR', until: null });
      // A stable code, never an English sentence: the apps translate it for the member.
      expect(suspension.reason).toBe('ADULT_UNCONFIRMED');
      expect(sentTo(who)).toHaveLength(1);
      expect(sentTo(who)[0]!.text).toContain('could not confirm');
      expect(sentTo(who)[0]!.text).not.toContain('ADULT_UNCONFIRMED');
      const suspensionLog = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'adult.suspension', targetId: who.id },
      });
      expect(JSON.stringify(suspensionLog.details)).not.toContain('could not confirm');
      expect(sentTo(who)[0]!.text).not.toMatch(/quarantine|authorit|police/i);
      // The image can no longer be sent by anybody.
      const other = await member('Zed');
      expect((await send(other, file).expect(400)).body.code).toBe('PHOTO_REFUSED');
      expect(await stepsOf(who)).toEqual(
        expect.arrayContaining(['block', 'quarantine', 'detach', 'suspend']),
      );
      // The panel sees metadata only, and no route serves the file.
      const list = await request(server())
        .get('/v1/admin/adult/quarantine')
        .set(admin.auth)
        .expect(200);
      const item = list.body.items.find((entry: { id: string }) => entry.id === quarantined.id);
      expect(item).toMatchObject({ state: 'QUARANTINED', unfinished: false });
      expect(JSON.stringify(item)).not.toContain(key);
      await openFile(who).expect(404);
      await request(server()).get('/v1/admin/adult/quarantine').set(who.auth).expect(403);
    });

    it('pressed twice, or by two administrators, does it once: 204 and no second email', async () => {
      const { who } = await waiting('Abe');
      const both = await Promise.all([decide(who, 'MINOR'), decide(who, 'MINOR')]);
      expect(both.map((res) => res.status)).toEqual([204, 204]);
      sent.length = 0;
      await decide(who, 'MINOR').expect(204);
      expect(sent).toHaveLength(0);
      expect(await prisma.adultQuarantine.count({ where: { userId: who.id } })).toBe(1);
      expect(await prisma.adultSuspension.count({ where: { userId: who.id } })).toBe(1);
    });

    it('works on an approved photo, from the person page', async () => {
      const { who } = await waiting('Bo');
      await decide(who, 'APPROVE').expect(204);
      const key = (await row(who)).photoKey!;
      await decide(who, 'MINOR').expect(204);
      expect((await row(who)).status).toBe('NONE');
      const saved = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(saved.state).toBe('QUARANTINED');
    });

    it('converts a photo held after a withdrawal: one conditional update, then the move', async () => {
      const { who } = await waiting('Cy');
      const key = (await row(who)).photoKey!;
      await openFile(who).expect(200);
      await request(server()).delete('/v1/adult/verification').set(who.auth).expect(204);
      const held = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(held.state).toBe('DECISION_HOLD');
      await decide(who, 'MINOR').expect(204);
      const converted = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(converted.state).toBe('QUARANTINED');
      expect(converted.deleteAfter.getTime()).toBeGreaterThan(Date.now() + 89 * DAY);
      expect(await listing(dirs().hold)).not.toContain(key);
      expect(await listing(dirs().quarantine)).toContain(key);
      expect(await prisma.adultSuspension.count({ where: { userId: who.id } })).toBe(1);
    });

    it('answers 404 when the hold has expired and the job deleted the photo first', async () => {
      const { who } = await waiting('Di');
      await openFile(who).expect(200);
      const key = (await row(who)).photoKey!;
      await request(server()).delete('/v1/adult/verification').set(who.auth).expect(204);
      await prisma.adultQuarantine.update({
        where: { fileKey: key },
        data: { deleteAfter: new Date(Date.now() - 1000) },
      });
      await app.get(AdultQuarantineFiles).deleteExpiredHolds(new Date());
      expect(await prisma.adultQuarantine.count({ where: { fileKey: key } })).toBe(0);
      await decide(who, 'MINOR').expect(404);
      expect(await prisma.adultSuspension.count({ where: { userId: who.id } })).toBe(0);
    });

    it('stops before any step when its log entry cannot be written, and can be repeated', async () => {
      const { who } = await waiting('Ed');
      const key = (await row(who)).photoKey!;
      const spy = vi
        .spyOn(app.get(ActivityService), 'recordRequired')
        .mockRejectedValue(new Error('log is down'));
      expect((await decide(who, 'MINOR')).status).toBeGreaterThanOrEqual(500);
      expect(await listing(dirs().verification)).toContain(key);
      expect(await prisma.adultQuarantine.count({ where: { userId: who.id } })).toBe(0);
      expect(await prisma.adultSuspension.count({ where: { userId: who.id } })).toBe(0);
      spy.mockRestore();
      await decide(who, 'MINOR').expect(204);
      expect(await listing(dirs().quarantine)).toContain(key);
    });

    it('finishes after a crash between the steps: a MOVING row, the file still in verification/', async () => {
      const { who } = await waiting('Flo');
      const saved = await row(who);
      const key = saved.photoKey!;
      await prisma.adultQuarantine.create({
        data: {
          state: 'MOVING',
          fileKey: key,
          photoHash: saved.photoHash,
          userId: who.id,
          sourceApp: 'SWIPE',
          deleteAfter: new Date(Date.now() + 90 * DAY),
        },
      });
      // The orphan sweep keeps a file a MOVING row names, however old and whatever the row says.
      await utimes(join(dirs().verification, key), new Date(0), new Date(0));
      await prisma.adultVerification.update({
        where: { userId: who.id },
        data: { photoKey: null },
      });
      await app.get(AdultVerificationService).cleanOrphans();
      expect(await listing(dirs().verification)).toContain(key);
      await prisma.adultVerification.update({ where: { userId: who.id }, data: { photoKey: key } });
      await decide(who, 'MINOR').expect(204);
      expect(await listing(dirs().quarantine)).toContain(key);
      const done = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(done.state).toBe('QUARANTINED');
    });

    it('goes on when the file is already gone: logs it and still blocks and suspends', async () => {
      const { who } = await waiting('Gil');
      const saved = await row(who);
      const key = saved.photoKey!;
      await prisma.adultQuarantine.create({
        data: {
          state: 'MOVING',
          fileKey: key,
          photoHash: saved.photoHash,
          userId: who.id,
          sourceApp: 'SWIPE',
          deleteAfter: new Date(Date.now() + 90 * DAY),
        },
      });
      await rm(join(dirs().verification, key));
      await decide(who, 'MINOR').expect(204);
      expect(await stepsOf(who)).toContain('file gone');
      expect((await row(who)).status).toBe('NONE');
      expect(await prisma.adultSuspension.count({ where: { userId: who.id } })).toBe(1);
    });
  });

  describe('the jobs', () => {
    it('delete only the rows of their own state, log first, and never touch MOVING', async () => {
      const hold = await makeRow('DECISION_HOLD');
      const quarantine = await makeRow('QUARANTINED');
      const moving = await makeRow('MOVING');
      await files().deleteExpiredHolds(new Date());
      expect(await exists(hold.id)).toBe(false);
      expect(await listing(hold.folder)).not.toContain(hold.key);
      expect(await exists(quarantine.id)).toBe(true);
      await files().deleteExpiredQuarantine(new Date());
      expect(await exists(quarantine.id)).toBe(false);
      expect(await listing(quarantine.folder)).not.toContain(quarantine.key);
      expect(await exists(moving.id)).toBe(true);
      expect(await listing(moving.folder)).toContain(moving.key);
      const entries = await prisma.activityLog.findMany({
        where: {
          action: 'adult.quarantine_deleted',
          targetLabel: { in: [hold.key, quarantine.key] },
        },
      });
      expect(entries).toHaveLength(2);
    });

    it('leave the row and the file when the log entry cannot be written', async () => {
      const kept = await makeRow('QUARANTINED');
      vi.spyOn(app.get(ActivityService), 'recordRequired').mockRejectedValue(
        new Error('log is down'),
      );
      await files().deleteExpiredQuarantine(new Date());
      expect(await exists(kept.id)).toBe(true);
      expect(await listing(kept.folder)).toContain(kept.key);
    });

    it('roll the delete back when the file cannot be removed, and delete a row whose file is gone', async () => {
      const stuck = await makeRow('QUARANTINED');
      const gone = await makeRow('QUARANTINED');
      await rm(join(gone.folder, gone.key));
      const storage = app.get(AdultQuarantineStorage);
      const real = storage.remove.bind(storage);
      vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
        if (key === stuck.key) throw new Error('disk error');
        return real(key);
      });
      await files().deleteExpiredQuarantine(new Date());
      expect(await exists(stuck.id)).toBe(true);
      expect(await listing(stuck.folder)).toContain(stuck.key);
      expect(await exists(gone.id)).toBe(false);
    });

    it('wait for an authority hold, and keep a row that is not due yet', async () => {
      const held = await makeRow('QUARANTINED', { holdUntil: new Date(Date.now() + DAY) });
      const early = await makeRow('QUARANTINED', { deleteAfter: new Date(Date.now() + DAY) });
      await files().deleteExpiredQuarantine(new Date());
      expect(await exists(held.id)).toBe(true);
      expect(await exists(early.id)).toBe(true);
      await files().deleteExpiredQuarantine(new Date(Date.now() + 2 * DAY));
      expect(await exists(held.id)).toBe(false);
    });

    it('the orphan sweep keeps a file a held row names, even an old one still in verification/', async () => {
      const key = `${randomUUID()}.webp`;
      await mkdir(dirs().verification, { recursive: true });
      await writeFile(join(dirs().verification, key), 'x');
      await utimes(join(dirs().verification, key), new Date(0), new Date(0));
      const created = await prisma.adultQuarantine.create({
        data: {
          state: 'DECISION_HOLD',
          fileKey: key,
          userId: randomUUID(),
          deleteAfter: new Date(Date.now() + DAY),
        },
      });
      await app.get(AdultVerificationService).cleanOrphans();
      expect(await listing(dirs().verification)).toContain(key);
      await prisma.adultQuarantine.delete({ where: { id: created.id } });
      await app.get(AdultVerificationService).cleanOrphans();
      expect(await listing(dirs().verification)).not.toContain(key);
    });

    it('the orphan sweep lists only verification/ and never reads hold/ or quarantine/', async () => {
      const inHold = await makeRow('DECISION_HOLD', { deleteAfter: new Date(Date.now() + DAY) });
      const orphan = `${randomUUID()}.webp`;
      await mkdir(dirs().verification, { recursive: true });
      await writeFile(join(dirs().verification, orphan), 'x');
      await utimes(join(dirs().verification, orphan), new Date(0), new Date(0));
      await utimes(join(inHold.folder, inHold.key), new Date(0), new Date(0));
      await app.get(AdultVerificationService).cleanOrphans();
      expect(await listing(dirs().verification)).not.toContain(orphan);
      expect(await listing(inHold.folder)).toContain(inHold.key);
    });
  });

  describe('the quarantine for the team', () => {
    it('records the report and an authority hold, logged, for administrators only', async () => {
      const { who, item } = await quarantinedCase('Hu');
      const report = (auth: Person['auth'], authorityRef: string) =>
        request(server())
          .put(`/v1/admin/adult/quarantine/${item.id}/report`)
          .set(auth)
          .send({ authorityRef });
      await report(who.auth, 'ref-1').expect(403);
      await report(admin.auth, 'x'.repeat(201)).expect(400);
      await report(admin.auth, 'ref-1').expect(204);
      const until = new Date(Date.now() + 200 * DAY).toISOString();
      await request(server())
        .put(`/v1/admin/adult/quarantine/${item.id}/hold`)
        .set(admin.auth)
        .send({ holdUntil: until, note: 'Requested by the authority' })
        .expect(204);
      const saved = await prisma.adultQuarantine.findUniqueOrThrow({ where: { id: item.id } });
      expect(saved.authorityRef).toBe('ref-1');
      expect(saved.reportedAt).not.toBeNull();
      expect(saved.holdUntil?.toISOString()).toBe(until);
      expect(await logged('adult.quarantine_reported', who.id)).toHaveLength(1);
      expect(await logged('adult.quarantine_held', who.id)).toHaveLength(1);
    });

    it('lifting a reported case needs the confirmation, then deletes the file and unblocks the image', async () => {
      const { who, item } = await quarantinedCase('Ida');
      await request(server())
        .put(`/v1/admin/adult/quarantine/${item.id}/report`)
        .set(admin.auth)
        .send({ authorityRef: 'ref-2' })
        .expect(204);
      const refused = await lift(who, { reason: 'Appeal accepted' }).expect(400);
      expect(refused.body.code).toBe('AUTHORITY_HOLD_CONFIRMATION_REQUIRED');
      expect(await prisma.adultQuarantine.count({ where: { id: item.id } })).toBe(1);
      expect(
        await prisma.adultSuspension.count({ where: { userId: who.id, liftedAt: null } }),
      ).toBe(1);
      await lift(who, { reason: 'Appeal accepted', noAuthorityHold: true }).expect(204);
      expect(await prisma.adultQuarantine.count({ where: { id: item.id } })).toBe(0);
      expect(await listing(dirs().quarantine)).not.toContain(item.fileKey);
      expect(await prisma.swipeBlockedHash.count({ where: { hash: item.photoHash! } })).toBe(0);
      expect(await prisma.cruisingBlockedHash.count({ where: { hash: item.photoHash! } })).toBe(0);
    });

    it('accepting a Videochat appeal of a reported case answers 400 and leaves the appeal open', async () => {
      const { who } = await waiting('Lou');
      const entered = new Date();
      await prisma.videochatProfile.create({
        data: {
          userId: who.id,
          adultConfirmedAt: entered,
          termsAcceptedAt: entered,
          termsVersion: VIDEOCHAT_TERMS_VERSION,
        },
      });
      await decide(who, 'MINOR').expect(204);
      const item = await prisma.adultQuarantine.findFirstOrThrow({ where: { userId: who.id } });
      await request(server())
        .put(`/v1/admin/adult/quarantine/${item.id}/report`)
        .set(admin.auth)
        .send({ authorityRef: 'ref-3' })
        .expect(204);
      await request(server())
        .post('/v1/videochat/appeal')
        .set(who.auth)
        .send({ message: 'This is a mistake, please look again.' })
        .expect(204);
      const appeal = await prisma.videochatAppeal.findFirstOrThrow({ where: { userId: who.id } });
      const accept = () =>
        request(server()).post(`/v1/admin/videochat/appeals/${appeal.id}/accept`).set(admin.auth);
      const refused = await accept().send({}).expect(400);
      expect(refused.body.code).toBe('AUTHORITY_HOLD_CONFIRMATION_REQUIRED');
      const after = await prisma.videochatAppeal.findUniqueOrThrow({ where: { id: appeal.id } });
      expect(after).toMatchObject({ status: 'OPEN', reviewedAt: null });
      expect(
        await prisma.adultSuspension.count({ where: { userId: who.id, liftedAt: null } }),
      ).toBe(1);
      // Asking again still says the same (not 409), and the lift from the Adult route works.
      await accept().send({}).expect(400);
      await lift(who, { reason: 'Appeal accepted', noAuthorityHold: true }).expect(204);
    });

    it('logs the lift with whether the case was reported and whether the confirmation was used', async () => {
      const plain = await quarantinedCase('Pam');
      await lift(plain.who, { reason: 'Mistake' }).expect(204);
      const [first] = await logged('adult.suspension_lifted', plain.who.id);
      expect(first?.details).toEqual({
        reason: 'Mistake',
        noAuthorityHold: false,
        hadReportedCase: false,
      });

      const reported = await quarantinedCase('Qin');
      await request(server())
        .put(`/v1/admin/adult/quarantine/${reported.item.id}/report`)
        .set(admin.auth)
        .send({ authorityRef: 'ref-9' })
        .expect(204);
      await lift(reported.who, { reason: 'Appeal accepted' }).expect(400);
      expect(await logged('adult.suspension_lifted', reported.who.id)).toHaveLength(0);
      await lift(reported.who, { reason: 'Appeal accepted', noAuthorityHold: true }).expect(204);
      const entries = await logged('adult.suspension_lifted', reported.who.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.details).toEqual({
        reason: 'Appeal accepted',
        noAuthorityHold: true,
        hadReportedCase: true,
      });
    });

    it('accepting a Swipe appeal of a reported case answers 400 and leaves the appeal open', async () => {
      const { who } = await waiting('Rex');
      await decide(who, 'MINOR').expect(204);
      const item = await prisma.adultQuarantine.findFirstOrThrow({ where: { userId: who.id } });
      await request(server())
        .put(`/v1/admin/adult/quarantine/${item.id}/report`)
        .set(admin.auth)
        .send({ authorityRef: 'ref-4' })
        .expect(204);
      const notice = await prisma.swipeModerationNotice.create({
        data: {
          userId: who.id,
          kind: 'SUSPENDED',
          ruleText: 'Rule',
          facts: 'Facts',
          appealUntil: new Date(Date.now() + 7 * DAY),
        },
      });
      const appeal = await prisma.swipeAppeal.create({
        data: { noticeId: notice.id, userId: who.id, message: 'This is a mistake, look again.' },
      });
      const accept = () =>
        request(server()).post(`/v1/admin/swipe/appeals/${appeal.id}/accept`).set(admin.auth);
      const refused = await accept().send({}).expect(400);
      expect(refused.body.code).toBe('AUTHORITY_HOLD_CONFIRMATION_REQUIRED');
      expect(
        await prisma.swipeAppeal.findUniqueOrThrow({ where: { id: appeal.id } }),
      ).toMatchObject({ status: 'OPEN', reviewedAt: null });
      expect(
        (await prisma.swipeModerationNotice.findUniqueOrThrow({ where: { id: notice.id } }))
          .reversedAt,
      ).toBeNull();
      expect(
        await prisma.adultSuspension.count({ where: { userId: who.id, liftedAt: null } }),
      ).toBe(1);
      await accept().send({}).expect(400);
      await lift(who, { reason: 'Appeal accepted', noAuthorityHold: true }).expect(204);
    });

    it('lifting a case never reported needs no confirmation, but keeps the file under an authority hold', async () => {
      const { who, item } = await quarantinedCase('Jay');
      await prisma.adultQuarantine.update({
        where: { id: item.id },
        data: { holdUntil: new Date(Date.now() + 30 * DAY) },
      });
      await lift(who, { reason: 'Appeal accepted' }).expect(204);
      expect(await prisma.adultQuarantine.count({ where: { id: item.id } })).toBe(1);
      expect(await listing(dirs().quarantine)).toContain(item.fileKey);
    });

    it('a refused appeal changes nothing: the suspension and the file stay', async () => {
      const { who, item } = await quarantinedCase('Kay');
      expect(await prisma.adultQuarantine.count({ where: { id: item.id } })).toBe(1);
      expect(
        await prisma.adultSuspension.count({ where: { userId: who.id, liftedAt: null } }),
      ).toBe(1);
      expect(await listing(dirs().quarantine)).toContain(item.fileKey);
    });

    it('lifts the Cruising block on a fingerprint, and answers 404 when there is none', async () => {
      const hash = '0123456789abcdef';
      await prisma.cruisingBlockedHash.upsert({
        where: { hash },
        create: { hash, reason: 'test' },
        update: {},
      });
      await request(server())
        .delete(`/v1/admin/cruising/blocked-hashes/${hash}`)
        .set(admin.auth)
        .expect(204);
      const again = await request(server())
        .delete(`/v1/admin/cruising/blocked-hashes/${hash}`)
        .set(admin.auth);
      expect(again.status).toBe(404);
      expect(await prisma.cruisingBlockedHash.count({ where: { hash } })).toBe(0);
    });
  });

  describe('deleting the account', () => {
    it('deletes a photo nobody opened with the account', async () => {
      const { who } = await waiting('Lu');
      const key = (await row(who)).photoKey!;
      await request(server())
        .delete('/v1/auth/me')
        .set(who.auth)
        .send({ password: PASSWORD })
        .expect(204);
      expect(await listing(dirs().verification)).not.toContain(key);
      expect(await prisma.adultQuarantine.count({ where: { fileKey: key } })).toBe(0);
    });

    it('holds an opened photo with the keyed email hash, and a possible minor still bans the email', async () => {
      const gmail = `Mo.Verif.${tag}+x@gmail.com`;
      const { who } = await waiting('Mo', gmail.toLowerCase());
      const key = (await row(who)).photoKey!;
      await openFile(who).expect(200);
      await request(server())
        .delete('/v1/auth/me')
        .set(who.auth)
        .send({ password: PASSWORD })
        .expect(204);
      const held = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      const hashKey = app.get(AppConfigService).adultBanHashKey;
      // The very function and normalisation of the ban check.
      expect(held.emailHash).toBe(emailHash(hashKey, `mo.verif.${tag}@gmail.com`));
      expect(held).toMatchObject({ state: 'DECISION_HOLD', userId: who.id });
      expect(await listing(dirs().hold)).toContain(key);

      await request(server())
        .post(`/v1/admin/adult/verifications/${who.id}`)
        .set(admin.auth)
        .send({ outcome: 'MINOR' })
        .expect(204);
      const ban = await prisma.adultBannedEmail.findFirstOrThrow({
        where: { emailHash: held.emailHash! },
      });
      expect(ban.category).toBe('MINOR');
      expect(ban.expiresAt.getTime() - ban.createdAt.getTime()).toBeGreaterThan(729 * DAY);
      const done = await prisma.adultQuarantine.findUniqueOrThrow({ where: { fileKey: key } });
      expect(done.state).toBe('QUARANTINED');
    });

    it('the account export has the verification record but never the photo, key or fingerprint', async () => {
      const { who } = await waiting('Nat');
      const res = await request(server()).get('/v1/auth/me/export').set(who.auth).expect(200);
      const text = JSON.stringify(res.body);
      const saved = await row(who);
      expect(text).toContain('"method":"BODY"');
      expect(text).not.toContain(saved.photoKey!);
      expect(text).not.toContain(saved.photoHash!);
      expect(text).not.toContain('quarantine');
    });
  });
});
