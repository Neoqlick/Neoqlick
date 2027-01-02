import { HttpException } from '@nestjs/common';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoQueue } from '../../common/media/video-queue.js';
import { AdultEvents } from '../adult/adult-events.js';
import type { AdultVerificationService } from '../adult/adult-verification.service.js';
import type { CruisingNotificationsService } from './cruising-notifications.service.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { MailService } from '../mail/mail.service.js';
import { dHash, processImage } from '../swipe/swipe-image.js';
import type { CruisingFfmpeg } from './cruising-ffmpeg.js';
import type { CruisingMediaRepository } from './cruising-media.repository.js';
import { CruisingMediaService } from './cruising-media.service.js';
import { CruisingMediaStorage } from './cruising-media.storage.js';
import type { CruisingRepository } from './cruising.repository.js';

const VERSION = 'v-test';
const ME = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-11-16T12:00:00Z');
const MEDIA_ID = '22222222-2222-4222-8222-222222222222';

function profile(overrides: Record<string, unknown> = {}) {
  return {
    userId: ME,
    termsVersion: VERSION,
    nickname: 'pier_fan',
    suspendedAt: null,
    suspendedUntil: null,
    verificationStatus: 'APPROVED',
    verificationKey: null,
    verificationNote: null,
    verificationTries: 0,
    verificationTriesSince: null,
    uploads: 0,
    uploadsSince: null,
    ...overrides,
  };
}

const png = (color: string) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: color } })
    .composite([
      {
        input: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="48"><rect width="32" height="48" fill="#fff"/></svg>',
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'cq-cruising-media-'));
  const config = {
    isTest: true,
    cruisingTermsVersion: VERSION,
    cruisingUploadsDir: dir,
    disk: { lowBytes: 0, minBytes: 0 },
    siteUrl: 'https://neoqlick.com',

    webappUrl: () => 'https://cruising.neoqlick.com',
  };
  const storage = new CruisingMediaStorage(config as unknown as AppConfigService);
  vi.spyOn(storage, 'diskLow').mockResolvedValue(false);
  const created: Record<string, unknown>[] = [];
  const media = {
    nextPosition: vi.fn().mockResolvedValue(0),
    refTaken: vi.fn().mockResolvedValue(false),
    blockedHashes: vi.fn().mockResolvedValue([]),
    createMedia: vi.fn().mockImplementation((data: Record<string, unknown>) => {
      const row = {
        id: MEDIA_ID,
        cover: false,
        width: null,
        height: null,
        durationSeconds: null,
        failure: null,
        storageKey: null,
        posterKey: null,
        // The column's default, as the database writes it.
        watermarked: false,
        ...data,
      };
      created.push(row);
      return Promise.resolve(row);
    }),
    mediaOf: vi.fn().mockImplementation(() => Promise.resolve(created)),
    findMedia: vi.fn(),
    finishVideo: vi.fn().mockResolvedValue(true),
    failVideo: vi.fn().mockResolvedValue(undefined),
    deleteMedia: vi.fn().mockResolvedValue(undefined),
    countOpenReportsOnMedia: vi.fn().mockResolvedValue(0),
    countOpenTakedownsOnMedia: vi.fn().mockResolvedValue(0),
    replaceMedia: vi.fn(),
    processing: vi.fn().mockResolvedValue([]),
    storageKeys: vi.fn().mockResolvedValue(new Set()),
    updateMedia: vi.fn().mockResolvedValue(undefined),
    setCover: vi.fn().mockResolvedValue(undefined),
    isGranted: vi.fn().mockResolvedValue(false),
    liveMediaOf: vi.fn().mockResolvedValue([]),
  };
  const repo = {
    findProfile: vi.fn().mockResolvedValue(profile()),
    updateProfile: vi.fn().mockResolvedValue(undefined),
    recipient: vi.fn().mockResolvedValue({ email: 'me@example.com', locale: 'EN' }),
    hiddenIds: vi.fn().mockResolvedValue([]),
    findProfileByNickname: vi.fn(),
  };
  const ffmpeg = {
    probe: vi.fn().mockResolvedValue({
      duration: 12,
      durationSeconds: 12,
      width: 1280,
      height: 720,
      hasAudio: true,
    }),
    transcode: vi
      .fn()
      .mockImplementation((_input: string, output: string) =>
        writeFile(output, Buffer.from('fake mp4')),
      ),
    poster: vi.fn().mockImplementation(() => png('#335')),
  };
  const sent: unknown[] = [];
  const mail = {
    send: vi.fn().mockImplementation((m: unknown) => (sent.push(m), Promise.resolve())),
  };
  const activity = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    notify: vi.fn().mockResolvedValue(undefined),
    notifyMany: vi.fn().mockResolvedValue(undefined),
  };
  // The account's one verification of the 18+ apps.
  const verification = {
    upload: vi.fn().mockResolvedValue({ status: 'PENDING' }),
    view: vi.fn().mockResolvedValue({ status: 'NONE', note: null }),
    withdraw: vi.fn().mockResolvedValue(undefined),
  };
  const events = new AdultEvents();
  const videos = new VideoQueue();
  const service = new CruisingMediaService(
    media as unknown as CruisingMediaRepository,
    repo as unknown as CruisingRepository,
    storage,
    ffmpeg as unknown as CruisingFfmpeg,
    activity as unknown as ActivityService,
    mail as unknown as MailService,
    config as unknown as AppConfigService,
    notifications as unknown as CruisingNotificationsService,
    verification as unknown as AdultVerificationService,
    events,
    videos,
  );
  /** A file as multer leaves it in the work folder. */
  const received = async (data: Buffer) => {
    const path = join(storage.incomingDir(), `tmp-${Math.random().toString(16).slice(2)}`);
    await writeFile(path, data);
    return { path, size: data.length };
  };
  const workFiles = () => readdir(storage.incomingDir());
  return {
    dir,
    storage,
    media,
    repo,
    ffmpeg,
    sent,
    activity,
    service,
    received,
    workFiles,
    notifications,
    verification,
    events,
    videos,
  };
}

/** A promise the test settles by hand. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const mp4Head = Buffer.concat([
  Buffer.from([0, 0, 0, 0x20]),
  Buffer.from('ftypisom'),
  Buffer.alloc(200),
]);

async function status(promise: Promise<unknown>): Promise<number | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
}

const replaced = (data: Record<string, unknown>) =>
  Promise.resolve({
    kind: 'done',
    item: { id: MEDIA_ID, cover: true, watermarked: false, ...data, album: 'PUBLIC', position: 3 },
    removed: { storageKey: 'old.webp', posterKey: null },
  });

describe('CruisingMediaService', () => {
  let t: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    t = await setup();
  });

  afterEach(async () => {
    await t.service.idle();
    await rm(t.dir, { recursive: true, force: true });
  });

  describe('uploads', () => {
    it('refuse members without a nickname (HTTP 409) and uploads without consent (HTTP 400)', async () => {
      t.repo.findProfile.mockResolvedValue(profile({ nickname: null }));
      expect(
        await status(t.service.upload(ME, await t.received(await png('#a00')), 'true', NOW)),
      ).toBe(409);
      t.repo.findProfile.mockResolvedValue(profile());
      expect(
        await status(t.service.upload(ME, await t.received(await png('#a00')), undefined, NOW)),
      ).toBe(400);
      // The received files are gone either way.
      expect(await t.workFiles()).toEqual([]);
    });

    it('refuse while the disk is low (HTTP 507) and nothing else about how many', async () => {
      vi.spyOn(t.storage, 'diskLow').mockResolvedValueOnce(true);
      expect(
        await status(t.service.upload(ME, await t.received(await png('#a00')), 'true', NOW)),
      ).toBe(507);
      expect(await t.workFiles()).toEqual([]);
    });

    it('take a photo past the old 12 photos and 20 uploads a day', async () => {
      // The profile still says it uploaded 20 today: nothing reads it any more.
      t.repo.findProfile.mockResolvedValue(profile({ uploads: 20, uploadsSince: NOW }));
      for (let index = 0; index < 3; index += 1) {
        await expect(
          t.service.upload(ME, await t.received(await png('#a00')), 'true', NOW),
        ).resolves.toMatchObject({ status: 'LIVE' });
      }
      expect(t.media.createMedia).toHaveBeenCalledTimes(3);
      expect(t.repo.updateProfile).not.toHaveBeenCalled();
    });

    it('turns a video away as busy only when the queue is long and the member is in it', async () => {
      const queue = (t.service as unknown as { queue: { id: string; ownerId: string }[] }).queue;
      const other = '99999999-9999-4999-8999-999999999999';
      // The made-up queue is not drained: only the answer of the upload is looked at.
      vi.spyOn(t.service as unknown as { enqueue: () => void }, 'enqueue').mockImplementation(
        () => undefined,
      );
      // A hundred of mine wait: another video of mine is turned away, with a code the website reads…
      queue.push(
        ...Array.from({ length: 100 }, (_, index) => ({ id: `queued-${index}`, ownerId: ME })),
      );
      const refused = await t.service
        .upload(ME, await t.received(mp4Head), 'true', NOW)
        .catch((e: unknown) => e);
      expect(refused).toMatchObject({
        status: 503,
        response: { code: 'VIDEO_QUEUE_BUSY' },
      });
      // …but a member with no video waiting still gets in: one person cannot stop everyone's.
      expect(
        await status(t.service.upload(other, await t.received(mp4Head), 'true', NOW)),
      ).not.toBe(503);
      // A photo does not wait for the transcoder.
      await expect(
        t.service.upload(ME, await t.received(await png('#a00')), 'true', NOW),
      ).resolves.toMatchObject({ kind: 'PHOTO' });

      queue.length = 0;
      // Far past that, the disk's ceiling turns away anyone.
      queue.push(
        ...Array.from({ length: 1000 }, (_, index) => ({
          id: `queued-${index}`,
          ownerId: `owner-${index}`,
        })),
      );
      expect(await status(t.service.upload(other, await t.received(mp4Head), 'true', NOW))).toBe(
        503,
      );
      queue.length = 0;
    });

    it('transcodes in turns between people, not in the order of whoever sent most', async () => {
      const order: string[] = [];
      const internals = t.service as unknown as {
        queue: { id: string; ownerId: string }[];
        enqueue: (video: { id: string; ownerId: string }) => void;
        transcode: (id: string) => Promise<void>;
      };
      vi.spyOn(internals, 'transcode').mockImplementation((id: string) => {
        order.push(id);
        return Promise.resolve();
      });
      internals.queue.push(
        { id: 'a1', ownerId: 'a' },
        { id: 'a2', ownerId: 'a' },
        { id: 'a3', ownerId: 'a' },
      );
      internals.enqueue({ id: 'b1', ownerId: 'b' });
      await t.service.idle();
      expect(order).toEqual(['a1', 'b1', 'a2', 'a3']);
    });

    it('keeps a number in `limits` that nobody reaches, for the website that still reads it', async () => {
      t.media.mediaOf.mockResolvedValue([]);
      const view = await t.service.myMedia(ME);
      expect(view.limits.photos).toBeGreaterThanOrEqual(1_000_000);
      expect(view.limits.videos).toBeGreaterThanOrEqual(1_000_000);
      expect(view.limits.perDay).toBeGreaterThanOrEqual(1_000_000);
    });

    it('refuse what is neither a photo nor a video (HTTP 400)', async () => {
      expect(
        await status(t.service.upload(ME, await t.received(Buffer.from('%PDF-1.7')), 'true', NOW)),
      ).toBe(400);
    });

    it('publish a photo at once, re-encoded and with no mark burned in, counting the day', async () => {
      const source = await png('#a00');
      const view = await t.service.upload(ME, await t.received(source), 'true', NOW);
      expect(view).toMatchObject({
        kind: 'PHOTO',
        status: 'LIVE',
        cover: true,
        width: 64,
        watermarked: false,
      });
      expect(view.ref).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      const stored = (await readdir(t.dir)).filter((name) => name.endsWith('.webp'));
      expect(stored).toHaveLength(1);
      // The stored pixels are the processed image's, byte for byte: no overlay.
      const plain = await processImage(source);
      expect((await readFile(join(t.dir, stored[0]!))).equals(plain!.data)).toBe(true);
      expect(t.media.createMedia).toHaveBeenCalledWith(
        expect.not.objectContaining({ watermarked: true }),
      );
      expect(t.repo.updateProfile).not.toHaveBeenCalled();
    });

    it('go into the private album', async () => {
      const view = await t.service.upload(
        ME,
        await t.received(await png('#a00')),
        'true',
        NOW,
        'PRIVATE',
      );
      expect(view).toMatchObject({ album: 'PRIVATE', cover: false });
    });

    it('refuse an image removed before (blocked hash)', async () => {
      const image = await png('#0a0');
      const webp = await sharp(image).webp({ quality: 82 }).toBuffer();
      t.media.blockedHashes.mockResolvedValue([await dHash(webp)]);
      expect(await status(t.service.upload(ME, await t.received(image), 'true', NOW))).toBe(400);
      expect((await readdir(t.dir)).filter((name) => name.endsWith('.webp'))).toEqual([]);
    });
  });

  describe('replacing a photo that carries the old mark', () => {
    const OLD = '33333333-3333-4333-8333-333333333333';
    const old = (overrides: Record<string, unknown> = {}) => ({
      id: OLD,
      ownerId: ME,
      kind: 'PHOTO',
      album: 'PUBLIC',
      status: 'LIVE',
      watermarked: true,
      cover: true,
      position: 3,
      storageKey: 'old.webp',
      posterKey: null,
      ...overrides,
    });
    const upload = async () =>
      t.service.upload(ME, await t.received(await png('#a00')), 'true', NOW, 'PUBLIC', OLD);

    it('takes the old place and removes the old file', async () => {
      t.media.findMedia.mockResolvedValue(old());
      t.media.replaceMedia.mockImplementation((_id: string, _owner: string, data) =>
        replaced(data),
      );
      const remove = vi.spyOn(t.storage, 'remove');
      const view = await upload();
      expect(view).toMatchObject({ kind: 'PHOTO', status: 'LIVE', watermarked: false });
      expect(t.media.replaceMedia).toHaveBeenCalledWith(
        OLD,
        ME,
        expect.not.objectContaining({ watermarked: true }),
      );
      expect(t.media.createMedia).not.toHaveBeenCalled();
      expect(remove).toHaveBeenCalledWith('old.webp');
    });

    it.each([
      ['missing', null, 404],
      ['someone else', old({ ownerId: '99999999-9999-4999-8999-999999999999' }), 404],
      ['a video', old({ kind: 'VIDEO' }), 400],
      ['not live', old({ status: 'HIDDEN' }), 409],
      ['not marked', old({ watermarked: false }), 409],
    ])(
      'answers the early check when the old item is %s, and writes nothing',
      async (_n, row, code) => {
        t.media.findMedia.mockResolvedValue(row);
        expect(await status(upload())).toBe(code);
        expect(t.media.replaceMedia).not.toHaveBeenCalled();
        expect(t.repo.updateProfile).not.toHaveBeenCalled();
        expect((await readdir(t.dir)).filter((name) => name.endsWith('.webp'))).toEqual([]);
      },
    );

    it('answers OK and keeps the new file when the old file cannot be removed', async () => {
      t.media.findMedia.mockResolvedValue(old());
      t.media.replaceMedia.mockImplementation((_id: string, _owner: string, data) =>
        replaced(data),
      );
      const remove = t.storage.remove.bind(t.storage);
      vi.spyOn(t.storage, 'remove').mockImplementation((key) =>
        key === 'old.webp' ? Promise.reject(new Error('EPERM')) : remove(key),
      );
      const view = await upload();
      expect(view).toMatchObject({ kind: 'PHOTO', status: 'LIVE' });
      expect((await readdir(t.dir)).filter((name) => name.endsWith('.webp'))).toHaveLength(1);
    });

    it('does not look at open reports: they are no condition (a refusal would reveal one)', async () => {
      t.media.findMedia.mockResolvedValue(old());
      t.media.replaceMedia.mockImplementation((_id: string, _owner: string, data) =>
        replaced(data),
      );
      await upload();
      expect(t.media.countOpenReportsOnMedia).not.toHaveBeenCalled();
      expect(t.media.countOpenTakedownsOnMedia).not.toHaveBeenCalled();
    });

    it('refuses a video as the new file', async () => {
      t.media.findMedia.mockResolvedValue(old());
      expect(
        await status(t.service.upload(ME, await t.received(mp4Head), 'true', NOW, 'PUBLIC', OLD)),
      ).toBe(400);
      expect(t.media.replaceMedia).not.toHaveBeenCalled();
    });

    it.each([
      ['changed', 409],
      ['gone', 404],
      ['blocked', 400],
    ])('answers %s from the transaction and removes the new file', async (kind, code) => {
      t.media.findMedia.mockResolvedValue(old());
      t.media.replaceMedia.mockResolvedValue({ kind });
      const remove = vi.spyOn(t.storage, 'remove');
      expect(await status(upload())).toBe(code);
      expect(remove).not.toHaveBeenCalledWith('old.webp');
      expect((await readdir(t.dir)).filter((name) => name.endsWith('.webp'))).toEqual([]);
      expect(t.repo.updateProfile).not.toHaveBeenCalled();
    });
  });

  describe('videos', () => {
    it('refuse one over 60 seconds', async () => {
      t.ffmpeg.probe.mockResolvedValueOnce({
        duration: 75,
        durationSeconds: 75,
        width: 640,
        height: 480,
        hasAudio: false,
      });
      expect(await status(t.service.upload(ME, await t.received(mp4Head), 'true', NOW))).toBe(400);
      expect(t.media.createMedia).not.toHaveBeenCalled();
    });

    it('puts its videos in the queue it is given, where the other apps wait too', async () => {
      const held = gate();
      t.ffmpeg.transcode.mockImplementationOnce(async (_input: string, output: string) => {
        await held.promise;
        await writeFile(output, Buffer.from('fake mp4'));
      });
      t.media.findMedia.mockResolvedValue({
        id: MEDIA_ID,
        status: 'PROCESSING',
        owner: { cruisingProfile: { nickname: 'pier_fan' } },
      });
      const other = '99999999-9999-4999-8999-999999999999';
      await t.service.upload(ME, await t.received(mp4Head), 'true', NOW);
      await t.service.upload(other, await t.received(mp4Head), 'true', NOW);
      // The first runs and the second waits, in the queue the service was given.
      expect(t.videos.running()).toMatchObject({ lane: 'cruising', ownerId: ME });
      expect(t.videos.waitingCount()).toBe(1);
      expect(t.videos.waitingOf(other)).toBe(1);
      held.open();
      await t.service.idle();
      expect(t.videos.waitingCount()).toBe(0);
    });

    it('wait PROCESSING, then go LIVE with the MP4 and an unmarked poster', async () => {
      t.media.findMedia.mockResolvedValue({
        id: MEDIA_ID,
        status: 'PROCESSING',
        owner: { cruisingProfile: { nickname: 'pier_fan' } },
      });
      const view = await t.service.upload(ME, await t.received(mp4Head), 'true', NOW);
      expect(view).toMatchObject({ kind: 'VIDEO', status: 'PROCESSING', durationSeconds: 12 });
      await t.service.idle();
      expect(t.ffmpeg.transcode).toHaveBeenCalledTimes(1);
      expect(t.media.finishVideo).toHaveBeenCalledWith(
        MEDIA_ID,
        expect.objectContaining({
          storageKey: expect.stringMatching(/\.mp4$/),
          posterKey: expect.stringMatching(/\.webp$/),
          width: 1280,
          height: 720,
        }),
      );
      const stored = await readdir(t.dir);
      expect(stored.filter((name) => /\.(mp4|webp)$/.test(name))).toHaveLength(2);
      // The poster is the processed frame as it is: no mark is burned into it.
      const posterName = stored.find((name) => name.endsWith('.webp'))!;
      const plain = await processImage(await png('#335'));
      expect((await readFile(join(t.dir, posterName))).equals(plain!.data)).toBe(true);
      // The upload and the work output are gone.
      expect(await t.workFiles()).toEqual([]);
    });

    it('fail (unreadable) when ffmpeg fails, keeping no file', async () => {
      t.ffmpeg.transcode.mockRejectedValueOnce(new Error('broken'));
      t.media.findMedia.mockResolvedValue({
        id: MEDIA_ID,
        status: 'PROCESSING',
        owner: { cruisingProfile: { nickname: 'pier_fan' } },
      });
      await t.service.upload(ME, await t.received(mp4Head), 'true', NOW);
      await t.service.idle();
      expect(t.media.failVideo).toHaveBeenCalledWith(MEDIA_ID, 'unreadable');
      expect(t.media.finishVideo).not.toHaveBeenCalled();
      expect((await readdir(t.dir)).filter((name) => name.includes('.'))).toEqual([]);
      expect(await t.workFiles()).toEqual([]);
    });

    it('fail (blocked) when the poster looks like a removed image', async () => {
      const frame = await png('#335');
      t.media.blockedHashes.mockResolvedValue([
        await dHash(await sharp(frame).webp({ quality: 82 }).toBuffer()),
      ]);
      t.media.findMedia.mockResolvedValue({
        id: MEDIA_ID,
        status: 'PROCESSING',
        owner: { cruisingProfile: { nickname: 'pier_fan' } },
      });
      await t.service.upload(ME, await t.received(mp4Head), 'true', NOW);
      await t.service.idle();
      expect(t.media.failVideo).toHaveBeenCalledWith(MEDIA_ID, 'blocked');
    });
  });

  describe('verification (one per account)', () => {
    it('writes a decision in the notification centre of Cruising members only', async () => {
      t.service.onApplicationBootstrap();
      t.events.verification.next({ userId: ME, status: 'APPROVED' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(t.notifications.notify).toHaveBeenCalledWith(ME, 'VERIFICATION_DECIDED', {
        status: 'APPROVED',
      });
      t.notifications.notify.mockClear();
      t.repo.findProfile.mockResolvedValue(null);
      t.events.verification.next({ userId: 'someone-else', status: 'REJECTED' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(t.notifications.notify).not.toHaveBeenCalled();
      t.service.onApplicationShutdown();
    });
  });

  it('cleans up files nothing points to once they are an hour old', async () => {
    const kept = await t.storage.write(Buffer.from('kept'));
    const orphan = await t.storage.write(Buffer.from('orphan'), 'mp4');
    t.media.storageKeys.mockResolvedValue(new Set([kept]));
    expect(await t.service.cleanupFiles(new Date(Date.now() + 2 * 60 * 60 * 1000))).toBe(1);
    expect(await t.storage.size(kept)).toBe(4);
    expect(await t.storage.size(orphan)).toBeUndefined();
  });

  describe('the private album', () => {
    const owner = { cruisingProfile: { suspendedAt: null, suspendedUntil: null } };
    const item = (album: 'PUBLIC' | 'PRIVATE') => ({
      id: MEDIA_ID,
      ownerId: 'owner',
      kind: 'PHOTO' as const,
      album,
      status: 'LIVE' as const,
      cover: true,
      owner,
    });

    it('moves an item into the other album; the cover stays public', async () => {
      t.media.findMedia.mockResolvedValue({ ...item('PUBLIC'), ownerId: ME });
      await t.service.updateMedia(ME, MEDIA_ID, { album: 'PRIVATE' });
      expect(t.media.updateMedia).toHaveBeenCalledWith(MEDIA_ID, {
        album: 'PRIVATE',
        cover: false,
      });
      await expect(
        t.service.updateMedia(ME, MEDIA_ID, { album: 'PRIVATE', cover: true }),
      ).rejects.toMatchObject({ status: 409 });
      // No count of what the other album holds.
      await t.service.updateMedia(ME, MEDIA_ID, { album: 'PRIVATE' });
      expect(t.media.updateMedia).toHaveBeenCalledTimes(2);
    });

    it('lets only grantees, the owner and the team see a private item', async () => {
      const viewer = { id: ME, isAdmin: false };
      expect(await t.service.visibleTo(viewer, item('PRIVATE'), NOW)).toBe(false);
      expect(await t.service.visibleTo(viewer, item('PUBLIC'), NOW)).toBe(true);
      t.media.isGranted.mockResolvedValueOnce(true);
      expect(await t.service.visibleTo(viewer, item('PRIVATE'), NOW)).toBe(true);
      expect(t.media.isGranted).toHaveBeenCalledWith('owner', ME);
      t.media.isGranted.mockResolvedValueOnce(true);
      t.repo.hiddenIds.mockResolvedValueOnce(['owner']);
      expect(await t.service.visibleTo(viewer, item('PRIVATE'), NOW)).toBe(false);
      expect(await t.service.visibleTo({ id: 'admin', isAdmin: true }, item('PRIVATE'), NOW)).toBe(
        true,
      );
    });

    it('lists a member’s private items only for grantees', async () => {
      t.repo.findProfileByNickname.mockResolvedValue({
        userId: 'owner',
        nickname: 'beach_guy',
        suspendedAt: null,
        suspendedUntil: null,
      });
      await t.service.memberMedia(ME, 'beach_guy', NOW);
      expect(t.media.liveMediaOf).toHaveBeenLastCalledWith('owner', false);
      t.media.isGranted.mockResolvedValueOnce(true);
      await t.service.memberMedia(ME, 'beach_guy', NOW);
      expect(t.media.liveMediaOf).toHaveBeenLastCalledWith('owner', true);
    });
  });
});
