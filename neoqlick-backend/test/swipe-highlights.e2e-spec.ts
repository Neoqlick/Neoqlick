import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SwipeArchiveRepository } from '../src/modules/swipe/swipe-archive.repository.js';
import { SwipeFlashLifeRepository } from '../src/modules/swipe/swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import {
  bootFlash,
  HOUR,
  type FlashData,
  type FlashHarness,
  type Person,
} from './flash-harness.js';

const DAY = 24 * HOUR;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

/** A 9:16 picture, as a stored Flash is. */
const picture = () =>
  sharp({ create: { width: 360, height: 640, channels: 3, background: '#7c3aed' } })
    .webp()
    .toBuffer();

/** The archive and the Destacados of Flashes, against a real database. */
describe('The archive and the Destacados (e2e)', () => {
  let h: FlashHarness;
  let life: SwipeFlashLifeService;
  let admin: Person;

  beforeAll(async () => {
    h = await bootFlash({ archiveFrom: SWIPE_TERMS_VERSION });
    life = h.app.get(SwipeFlashLifeService);
    admin = await h.member({ role: Role.ADMIN });
  });

  afterEach(async () => {
    await h.clean();
    vi.restoreAllMocks();
    h.arrange();
    h.app.get(SwipeArchiveRepository).forget();
  });

  afterAll(async () => {
    await h?.close();
  });

  const call = (method: 'get' | 'post' | 'patch' | 'delete' | 'put', who: Person, path: string) =>
    request(h.server())[method](`/v1${path}`).set(who.auth);
  const bin = (who: Person, path: string, method: 'get' | 'head' = 'get') =>
    (method === 'get'
      ? request(h.server()).get(`/v1${path}`)
      : request(h.server()).head(`/v1${path}`)
    )
      .set(who.auth)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });

  /** A Flash whose time is up: the job ends it. */
  const due = (owner: Person, extra: FlashData = {}) =>
    h.flash(owner, {
      createdAt: new Date(Date.now() - 26 * HOUR),
      expiresAt: new Date(Date.now() - 2 * HOUR),
      fileBytes: 1000,
      ...extra,
    });

  /** A Flash that ended by time and sits in its author's archive. */
  const archived = (owner: Person, extra: FlashData = {}) =>
    h.flash(owner, {
      status: 'EXPIRED',
      createdAt: new Date(Date.now() - 30 * HOUR),
      expiresAt: new Date(Date.now() - 6 * HOUR),
      endedAt: new Date(Date.now() - 6 * HOUR),
      endReason: 'TIME',
      archivedAt: new Date(Date.now() - 5 * HOUR),
      fileBytes: 1000,
      ...extra,
    });

  /** A live Flash ends by time with its author's archive off: nothing but a Destacado keeps it. */
  const endedUnarchived = (flashId: string) =>
    h.prisma.swipeFlash.update({
      where: { id: flashId },
      data: {
        status: 'EXPIRED',
        expiresAt: new Date(Date.now() - 6 * HOUR),
        endedAt: new Date(Date.now() - 6 * HOUR),
        endReason: 'TIME',
      },
    });

  const exists = async (key: string | null) =>
    key !== null && (await h.storage.list()).some((file) => file.key === key);

  const highlight = async (owner: Person, flashIds: string[], title = 'Trips') => {
    const res = await call('post', owner, '/swipe/highlights').send({ title, flashIds });
    if (res.status !== 201) throw new Error(`create answered ${res.status}: ${res.text}`);
    return (res.body as { id: string }).id;
  };

  /** An author with an archived DECK Flash and an archived MATCHES one, both in a Destacado. */
  async function scene() {
    const author = await h.member();
    // A live public photo: a stranger's search of the person page finds a page only with one.
    await h.prisma.swipePhoto.create({
      data: {
        ref: `P${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
        ownerId: author.id,
        storageKey: `photo-${randomUUID()}`,
        width: 3,
        height: 4,
        hash: 'b6b6b6b6b6b6b6b6',
      },
    });
    const deck = await archived(author, { audience: 'DECK' });
    const matches = await archived(author, { audience: 'MATCHES' });
    const id = await highlight(author, [deck.id, matches.id], 'Both');
    return { author, deck, matches, id };
  }

  /** The ids of a Destacado a person sees, or the status that refused them. */
  const items = async (who: Person, id: string) => {
    const res = await call('get', who, `/swipe/highlights/${id}`);
    return res.status === 200
      ? (res.body as { items: { id: string }[] }).items.map((i) => i.id)
      : res.status;
  };

  const report = (who: Person, id: string, flashId: string, body: object) =>
    call('post', who, `/swipe/highlights/${id}/items/${flashId}/report`).send(body);
  const block = (who: Person, body: object) => call('post', who, '/swipe/people/block').send(body);

  /** A Destacado of one Flash with a cover cut from it: its id and the cover's own file. */
  const cropped = async (author: Person, flash: { id: string }) => {
    const res = await call('post', author, '/swipe/highlights').send({
      flashIds: [flash.id],
      cover: { flashId: flash.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
    });
    const id = (res.body as { id: string }).id;
    const key = (await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id } })).coverKey;
    return { id, key };
  };
  const whole = (who: Person, body: object) => call('delete', who, '/swipe/archive').send(body);

  // ---- What ends into the archive ---------------------------------------------------------------

  describe('a Flash that ends', () => {
    it('is NOT archived when it can be opened once: its file goes as before, whatever the switch and the terms', async () => {
      const author = await h.member();
      const flash = await due(author, { viewMode: 'ONCE' });
      await life.expireFlashes();
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ status: 'EXPIRED', archivedAt: null, storageKey: null });
      expect(await exists(flash.storageKey)).toBe(false);
      // The one next to it, opened as often as they like, is archived.
      const window = await due(author);
      await life.expireFlashes();
      expect((await h.reload(window.id))?.archivedAt).not.toBeNull();
    });

    it('is archived when it ends by time, its author keeps an archive and accepted the terms', async () => {
      const author = await h.member();
      const flash = await due(author);
      await life.expireFlashes();
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({
        status: 'EXPIRED',
        endReason: 'TIME',
        storageKey: flash.storageKey,
      });
      expect(row?.archivedAt).not.toBeNull();
      expect(await exists(flash.storageKey)).toBe(true);
    });

    it('is kept with no time limit: the jobs a year later leave the file', async () => {
      const author = await h.member();
      const flash = await due(author);
      await life.expireFlashes();
      const later = new Date(Date.now() + 400 * DAY);
      await life.expireFlashes(later);
      await life.flashCatchUp(later);
      await life.socialCleanup(later);
      const row = await h.reload(flash.id);
      expect(row?.storageKey).toBe(flash.storageKey);
      expect(await exists(flash.storageKey)).toBe(true);
    });

    it('is not archived when the author turned the archive off, and what is kept stays', async () => {
      const author = await h.member();
      const old = await archived(author);
      expect(
        (await call('patch', author, '/swipe/profile').send({ keepArchive: false })).status,
      ).toBe(200);
      const flash = await due(author);
      await life.expireFlashes();
      const row = await h.reload(flash.id);
      expect(row?.archivedAt).toBeNull();
      expect(row?.storageKey).toBeNull();
      expect(await exists(flash.storageKey)).toBe(false);
      // The one already in the archive stays, through the jobs too.
      await life.expireFlashes(new Date(Date.now() + 90 * DAY));
      expect((await h.reload(old.id))?.archivedAt).not.toBeNull();
      expect(await exists(old.storageKey)).toBe(true);
      const status = await call('get', author, '/swipe/me');
      expect((status.body as { profile: { keepArchive: boolean } }).profile.keepArchive).toBe(
        false,
      );
    });

    it('is not archived before the terms of the archive were accepted', async () => {
      const author = await h.member({ terms: '2026-12-01.2' });
      const flash = await due(author);
      await life.expireFlashes();
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ status: 'EXPIRED', archivedAt: null, storageKey: null });
      expect(await exists(flash.storageKey)).toBe(false);
    });

    it('is not archived when its author deleted it', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      expect((await h.del(author, flash.id)).status).toBe(204);
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ archivedAt: null, storageKey: null, endReason: 'AUTHOR' });
      expect(await exists(flash.storageKey)).toBe(false);
    });

    it('is not archived when it ends by a lost standing', async () => {
      const author = await h.member({ active: false });
      const flash = await h.flash(author);
      await life.expireFlashes();
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ status: 'EXPIRED', endReason: 'STANDING', archivedAt: null });
      expect(row?.storageKey).toBeNull();
    });

    it('is not archived when a report holds it (its file follows the hold), nor when released', async () => {
      const author = await h.member();
      const reporter = await h.member();
      const flash = await due(author);
      await h.prisma.swipeReport.create({
        data: {
          reporterId: reporter.id,
          reportedId: author.id,
          flashId: flash.id,
          about: 'FLASH',
          reason: 'SPAM',
          transcript: [],
        },
      });
      await life.expireFlashes();
      const held = await h.reload(flash.id);
      expect(held).toMatchObject({ status: 'HELD', archivedAt: null });
      expect(await exists(flash.storageKey)).toBe(true);
      // The case is closed and the term is over: the file follows the release, it is not archived.
      await h.prisma.swipeReport.updateMany({
        where: { flashId: flash.id },
        data: { status: 'DISMISSED' },
      });
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { fileKeepUntil: new Date(Date.now() - HOUR) },
      });
      await life.flashCatchUp();
      const released = await h.reload(flash.id);
      expect(released).toMatchObject({ status: 'EXPIRED', archivedAt: null, storageKey: null });
      expect(await exists(flash.storageKey)).toBe(false);
    });

    it('is not archived when it was hidden and ends hidden, but is when it was restored while live', async () => {
      const author = await h.member();
      const hidden = await due(author, { status: 'HIDDEN', hiddenCause: 'TEAM' });
      const restored = await due(author);
      await life.expireFlashes();
      expect(await h.reload(hidden.id)).toMatchObject({ status: 'HELD', archivedAt: null });
      expect((await h.reload(restored.id))?.archivedAt).not.toBeNull();
    });

    it('is archived with no race between the expiry and the file job', async () => {
      const author = await h.member();
      const flash = await due(author);
      const repo = h.app.get(SwipeFlashLifeRepository);
      const settled = await Promise.all([
        repo.settle(flash.id, { kind: 'FILE' }),
        repo.settle(flash.id, { kind: 'END', trigger: 'TIME' }),
        repo.settle(flash.id, { kind: 'FILE' }),
        repo.settle(flash.id, { kind: 'END', trigger: 'TIME' }),
      ]);
      expect(settled.every((one) => one.removeKey === null)).toBe(true);
      const row = await h.reload(flash.id);
      expect(row?.archivedAt).not.toBeNull();
      expect(row?.storageKey).toBe(flash.storageKey);
      expect(await exists(flash.storageKey)).toBe(true);
    });

    it('pauses archiving at the capacity: the file goes as it does today, nothing kept is deleted, publishing works', async () => {
      const author = await h.member();
      const kept = await archived(author, { fileBytes: 900 });
      const config = h.app.get(AppConfigService);
      const used = await h.app
        .get(SwipeArchiveRepository)
        .usedBytes(h.prisma, Date.now() + 10 * DAY);
      vi.spyOn(config, 'swipeArchiveMaxBytes', 'get').mockReturnValue(used + 500);
      h.app.get(SwipeArchiveRepository).forget();
      const big = await due(author, { fileBytes: 900 });
      await life.expireFlashes();
      expect(await h.reload(big.id)).toMatchObject({
        status: 'EXPIRED',
        archivedAt: null,
        storageKey: null,
      });
      expect(await exists(big.storageKey)).toBe(false);
      expect(await exists(kept.storageKey)).toBe(true);
      // Publishing still works while archiving is paused, and records the size of the file.
      const res = await call('post', author, '/swipe/flashes')
        .field('viewMode', 'WINDOW')
        .field('audience', 'DECK')
        .attach('file', await picture(), { filename: 'a.webp', contentType: 'image/webp' });
      expect(res.status).toBe(201);
      const made = await h.reload((res.body as { id: string }).id);
      const stored = await h.storage.readAll(made?.storageKey ?? '');
      expect(made?.fileBytes).toBe(stored?.length);
    });
  });

  describe('nothing is archived while the terms version is unset', () => {
    it('keeps the 24-hour promise for everybody', async () => {
      const other = await bootFlash();
      try {
        const author = await other.member();
        const flash = await other.flash(author, {
          createdAt: new Date(Date.now() - 26 * HOUR),
          expiresAt: new Date(Date.now() - 2 * HOUR),
        });
        await other.app.get(SwipeFlashLifeService).expireFlashes();
        const row = await other.reload(flash.id);
        expect(row).toMatchObject({ status: 'EXPIRED', archivedAt: null, storageKey: null });
        // And no Destacado can be made: the file would outlive the promise.
        const live = await other.flash(author);
        const res = await request(other.server())
          .post('/v1/swipe/highlights')
          .set(author.auth)
          .send({ flashIds: [live.id] });
        expect(res.status).toBe(409);
        expect((res.body as { code?: string }).code).toBe('ARCHIVE_TERMS');
      } finally {
        await other.clean();
        await other.close();
      }
    });
  });

  describe('the real configuration: archiving starts with the terms version of this release', () => {
    it('archives the Flash of an author who accepted the new terms, and not one who accepted the version before', async () => {
      const real = await bootFlash({ realArchiveFrom: true });
      try {
        const accepted = await real.member();
        const before = await real.member({ terms: '2026-12-04.1' });
        const ended = async (author: Person) =>
          real.flash(author, {
            createdAt: new Date(Date.now() - 26 * HOUR),
            expiresAt: new Date(Date.now() - 2 * HOUR),
          });
        const kept = await ended(accepted);
        const gone = await ended(before);
        await real.app.get(SwipeFlashLifeService).expireFlashes();
        expect(await real.reload(kept.id)).toMatchObject({
          status: 'EXPIRED',
          archivedAt: expect.any(Date),
          storageKey: expect.any(String),
        });
        expect(await real.reload(gone.id)).toMatchObject({
          status: 'EXPIRED',
          archivedAt: null,
          storageKey: null,
        });
      } finally {
        await real.clean();
        await real.close();
      }
    });
  });

  // ---- The archive screen ----------------------------------------------------------------------

  describe('the author’s archive', () => {
    it('lists the ended Flashes with a kept file, 24 a page, and serves the file to the author alone', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const one = await archived(author);
      await h.flash(author); // live: not in the archive
      await archived(author, { status: 'HIDDEN', hiddenCause: 'REPORT' }); // hidden: not listed
      const res = await call('get', author, '/swipe/archive');
      expect(res.status).toBe(200);
      const body = res.body as {
        items: { id: string; ref: string; highlighted: boolean }[];
        page: number;
        totalPages: number;
      };
      expect(body.items.map((item) => item.id)).toEqual([one.id]);
      expect(body).toMatchObject({ page: 1, totalPages: 1 });
      expect(res.headers['cache-control']).toBe('no-store, private');
      const file = await bin(author, `/swipe/archive/${one.id}/file`);
      expect(file.status).toBe(200);
      expect(file.headers['referrer-policy']).toBe('no-referrer');
      expect(Buffer.compare(file.body as Buffer, one.bytes)).toBe(0);
      expect((await bin(stranger, `/swipe/archive/${one.id}/file`)).status).toBe(404);
      expect((await bin(author, `/swipe/archive/${one.id}/file`, 'head')).status).toBe(404);
      expect((await bin(author, '/swipe/archive/not-an-id/file')).status).toBe(404);
      expect((await call('get', author, '/swipe/archive?page=0')).status).toBe(400);
    });

    it('works for the author while suspended and on old terms', async () => {
      const suspended = await h.member({ suspended: true });
      const oldTerms = await h.member({ terms: '2026-12-01.2' });
      for (const person of [suspended, oldTerms]) {
        const flash = await archived(person);
        expect((await call('get', person, '/swipe/archive')).status).toBe(200);
        expect((await bin(person, `/swipe/archive/${flash.id}/file`)).status).toBe(200);
        expect((await call('delete', person, `/swipe/archive/${flash.id}`)).status).toBe(204);
      }
    });

    it('deletes one: out of the archive and every Destacado, the file goes, idempotent, foreign ids change nothing', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const flash = await archived(author);
      const other = await archived(author);
      const id = await highlight(author, [flash.id, other.id]);
      expect((await call('delete', stranger, `/swipe/archive/${flash.id}`)).status).toBe(204);
      expect((await h.reload(flash.id))?.archivedAt).not.toBeNull();
      expect((await call('delete', author, `/swipe/archive/${flash.id}`)).status).toBe(204);
      expect((await call('delete', author, `/swipe/archive/${flash.id}`)).status).toBe(204);
      expect((await call('delete', author, `/swipe/archive/${UNKNOWN}`)).status).toBe(204);
      expect((await call('delete', author, '/swipe/archive/not-an-id')).status).toBe(204);
      expect(await h.reload(flash.id)).toMatchObject({ archivedAt: null, storageKey: null });
      expect(await exists(flash.storageKey)).toBe(false);
      expect(await h.prisma.swipeHighlightItem.count({ where: { highlightId: id } })).toBe(1);
      expect(await exists(other.storageKey)).toBe(true);
    });

    it('deletes several at once: the author’s own only, others skipped silently, an emptied Destacado goes with its cover', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const a = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const b = await archived(author);
      const keep = await archived(author);
      const foreign = await archived(stranger);
      const emptied = (
        await call('post', author, '/swipe/highlights').send({
          flashIds: [a.id],
          cover: { flashId: a.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
        })
      ).body as { id: string };
      const partly = await highlight(author, [b.id, keep.id]);
      const cover = (await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id: emptied.id } }))
        .coverKey;
      const del = (who: Person, ids: string[]) =>
        call('post', who, '/swipe/archive/delete').send({ ids });
      expect((await del(author, [a.id, b.id, foreign.id, UNKNOWN])).body).toEqual({ deleted: 2 });
      expect(await h.reload(a.id)).toMatchObject({ archivedAt: null, storageKey: null });
      expect(await h.reload(b.id)).toMatchObject({ archivedAt: null, storageKey: null });
      expect((await h.reload(foreign.id))?.archivedAt).not.toBeNull();
      expect(await exists(foreign.storageKey)).toBe(true);
      expect(await exists(cover)).toBe(false);
      expect(await h.prisma.swipeHighlight.count({ where: { id: emptied.id } })).toBe(0);
      expect(await h.prisma.swipeHighlightItem.count({ where: { highlightId: partly } })).toBe(1);
      expect((await del(author, [a.id])).body).toEqual({ deleted: 0 });
      // The bad bodies.
      expect((await del(author, [])).status).toBe(400);
      expect((await del(author, [keep.id, keep.id])).status).toBe(400);
      expect(
        (
          await del(
            author,
            Array.from({ length: 51 }, () => randomUUID()),
          )
        ).status,
      ).toBe(400);
      expect((await del(author, ['nope'])).status).toBe(400);
      expect((await call('post', author, '/swipe/archive/delete').send({})).status).toBe(400);
    });

    it('deletes the whole archive only when confirmed, slice by slice, and nobody else’s', async () => {
      const author = await h.member();
      const stranger = await h.member();
      await h.prisma.swipeFlash.createMany({
        data: Array.from({ length: 52 }, () => ({
          ref: `FA${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: author.id,
          width: 3,
          height: 4,
          hash: 'a5a5a5a5a5a5a5a5',
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'EXPIRED' as const,
          createdAt: new Date(Date.now() - 30 * HOUR),
          expiresAt: new Date(Date.now() - 6 * HOUR),
          endedAt: new Date(Date.now() - 6 * HOUR),
          archivedAt: new Date(Date.now() - 5 * HOUR),
        })),
      });
      const withFile = await archived(author, {
        storageKey: await h.storage.write(await picture()),
      });
      const other = await archived(stranger);
      const second = await archived(author);
      const id = await highlight(author, [second.id, withFile.id]);
      expect((await whole(author, {})).status).toBe(400);
      expect((await whole(author, { confirm: 'yes' })).status).toBe(400);
      expect(
        await h.prisma.swipeFlash.count({
          where: { ownerId: author.id, archivedAt: { not: null } },
        }),
      ).toBe(54);
      expect((await whole(author, { confirm: 'DELETE_ARCHIVE' })).body).toEqual({
        deleted: 54,
        more: false,
      });
      expect(
        await h.prisma.swipeFlash.count({
          where: { ownerId: author.id, archivedAt: { not: null } },
        }),
      ).toBe(0);
      expect(await exists(withFile.storageKey)).toBe(false);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      expect((await h.reload(other.id))?.archivedAt).not.toBeNull();
      expect((await whole(author, { confirm: 'DELETE_ARCHIVE' })).body).toEqual({
        deleted: 0,
        more: false,
      });
    });

    it('keeps the file HELD, and in the archive, while a case is open (the settle path of a delete)', async () => {
      const author = await h.member();
      const reporter = await h.member();
      const flash = await archived(author);
      await h.prisma.swipeReport.create({
        data: {
          reporterId: reporter.id,
          reportedId: author.id,
          flashId: flash.id,
          about: 'FLASH',
          reason: 'SPAM',
          transcript: [],
        },
      });
      expect((await call('delete', author, `/swipe/archive/${flash.id}`)).status).toBe(204);
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ status: 'HELD', archivedAt: null, storageKey: flash.storageKey });
      expect(await exists(flash.storageKey)).toBe(true);
    });

    it('does not let the delete of a Flash route keep an ended file in a Destacado', async () => {
      const author = await h.member();
      const live = await h.flash(author);
      const id = await highlight(author, [live.id]);
      expect((await h.del(author, live.id)).status).toBe(204);
      expect(await h.prisma.swipeHighlightItem.count({ where: { highlightId: id } })).toBe(0);
      expect(await exists(live.storageKey)).toBe(false);
    });
  });

  // ---- Making and changing Destacados -----------------------------------------------------------

  describe('a Destacado', () => {
    it('is made from live and archived Flashes, and read back by its author with all of them', async () => {
      const author = await h.member();
      const live = await h.flash(author);
      const kept = await archived(author);
      const id = await highlight(author, [kept.id, live.id], 'Summer');
      const mine = await call('get', author, '/swipe/highlights/mine');
      expect(mine.body).toEqual({
        items: [{ id, title: 'Summer', count: 2, coverFlashId: kept.id, position: 0 }],
      });
      // A live Flash is in the Destacado but not shown until it has ended.
      const read = await call('get', author, `/swipe/highlights/${id}`);
      expect(read.status).toBe(200);
      expect((read.body as { items: unknown[] }).items).toHaveLength(1);
      // The live one ends by time: the Destacado keeps it although the archive may be off.
      await call('patch', author, '/swipe/profile').send({ keepArchive: false });
      await h.prisma.swipeFlash.update({
        where: { id: live.id },
        data: { expiresAt: new Date(Date.now() - HOUR) },
      });
      await life.expireFlashes();
      expect(await h.reload(live.id)).toMatchObject({
        status: 'EXPIRED',
        archivedAt: null,
        storageKey: live.storageKey,
      });
      expect(await exists(live.storageKey)).toBe(true);
      const again = await call('get', author, `/swipe/highlights/${id}`);
      expect((again.body as { items: unknown[] }).items).toHaveLength(2);
    });

    it('refuses an ONCE Flash, one that is not theirs, one hidden or removed, and the default name is Highlights', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const once = await h.flash(author, { viewMode: 'ONCE' });
      const foreign = await h.flash(stranger);
      const hidden = await archived(author, { status: 'HIDDEN', hiddenCause: 'REPORT' });
      const gone = await archived(author, { status: 'REMOVED', archivedAt: null });
      const notKept = await h.flash(author, {
        status: 'EXPIRED',
        archivedAt: null,
        expiresAt: new Date(Date.now() - HOUR),
      });
      for (const [flash, code] of [
        [once, 'HIGHLIGHT_ONCE'],
        [foreign, 'HIGHLIGHT_NOT_OWN'],
        [hidden, 'HIGHLIGHT_NOT_KEPT'],
        [gone, 'HIGHLIGHT_NOT_KEPT'],
        [notKept, 'HIGHLIGHT_NOT_KEPT'],
      ] as const) {
        const res = await call('post', author, '/swipe/highlights').send({ flashIds: [flash.id] });
        expect([res.status, (res.body as { code: string }).code]).toEqual([409, code]);
      }
      expect(await h.prisma.swipeHighlight.count({ where: { ownerId: author.id } })).toBe(0);
      const ok = await h.flash(author);
      const made = await call('post', author, '/swipe/highlights').send({ flashIds: [ok.id] });
      expect(made.status).toBe(201);
      const mine = await call('get', author, '/swipe/highlights/mine');
      expect((mine.body as { items: { title: string }[] }).items[0]?.title).toBe('Highlights');
    });

    it('has no count of Destacados or of Flashes in them, and keeps the request, the name and the contact rules', async () => {
      const author = await h.member();
      const flashes = await h.prisma.swipeFlash.createManyAndReturn({
        data: Array.from({ length: 205 }, () => ({
          ref: `FL${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: author.id,
          width: 3,
          height: 4,
          hash: 'a5a5a5a5a5a5a5a5',
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'LIVE' as const,
          createdAt: new Date(Date.now() - HOUR),
          expiresAt: new Date(Date.now() + 10 * HOUR),
        })),
        select: { id: true },
      });
      const ids = flashes.map((flash) => flash.id);
      const post = (flashIds: string[], title = 'x') =>
        call('post', author, '/swipe/highlights').send({ title, flashIds });
      // The body of one request is bounded (technical), the name and the contact rule are not changed.
      expect((await post(ids.slice(0, 201))).status).toBe(400);
      expect((await post([ids[0]!], 'a'.repeat(25))).status).toBe(400);
      expect((await post([ids[0]!], 'mail me a@b.com')).status).toBe(400);
      expect((await post([ids[0]!], '   ')).status).toBe(400);
      // 200 in one (past the old 30), then 5 more added to it: 205 in one Destacado.
      const first = await post(ids.slice(0, 200));
      expect(first.status).toBe(201);
      const id = (first.body as { id: string }).id;
      const add = await call('patch', author, `/swipe/highlights/${id}`).send({
        add: ids.slice(200),
      });
      expect(add.status).toBe(200);
      expect(await h.prisma.swipeHighlightItem.count({ where: { highlightId: id } })).toBe(205);
      // Past the old 60 distinct Flashes and the old 10 Destacados: twelve more, each repeating a Flash.
      for (let i = 0; i < 12; i += 1) expect((await post([ids[i]!])).status).toBe(201);
      expect(await h.prisma.swipeHighlight.count({ where: { ownerId: author.id } })).toBe(13);
      const mine = await call('get', author, '/swipe/highlights/mine');
      expect((mine.body as { items: unknown[] }).items).toHaveLength(13);
      // The order of a Destacado of 205 names all of them, in one statement.
      const reversed = ids.toReversed();
      const order = await call('patch', author, `/swipe/highlights/${id}`).send({
        order: reversed,
      });
      expect(order.status).toBe(200);
      const held = await h.prisma.swipeHighlightItem.findMany({
        where: { highlightId: id },
        orderBy: { position: 'asc' },
      });
      expect(held.map((item) => item.flashId)).toEqual(reversed);
      expect(held.map((item) => item.position)).toEqual(ids.map((_, index) => index));
    }, 60_000);

    it('answers 507 over the capacity, creates nothing, and counts only what is not kept yet', async () => {
      const author = await h.member();
      const live = await h.flash(author, { fileBytes: 800 });
      const kept = await archived(author, { fileBytes: 800 });
      const config = h.app.get(AppConfigService);
      const used = await h.app
        .get(SwipeArchiveRepository)
        .usedBytes(h.prisma, Date.now() + 10 * DAY);
      vi.spyOn(config, 'swipeArchiveMaxBytes', 'get').mockReturnValue(used + 500);
      h.app.get(SwipeArchiveRepository).forget();
      const res = await call('post', author, '/swipe/highlights').send({ flashIds: [live.id] });
      expect(res.status).toBe(507);
      expect((res.body as { code: string }).code).toBe('ARCHIVE_FULL');
      expect(await h.prisma.swipeHighlight.count({ where: { ownerId: author.id } })).toBe(0);
      // A Flash already kept adds nothing to the disk: it still fits.
      expect(
        (await call('post', author, '/swipe/highlights').send({ flashIds: [kept.id] })).status,
      ).toBe(201);
    });

    it('renames, reorders, adds and removes; removing the last keeper of an unarchived file deletes it', async () => {
      const author = await h.member();
      const a = await archived(author);
      // `b` was live when it went in, then ended with the archive off: the Destacado alone keeps it.
      const b = await h.flash(author);
      const id = await highlight(author, [a.id, b.id]);
      await endedUnarchived(b.id);
      const patch = (body: object) => call('patch', author, `/swipe/highlights/${id}`).send(body);
      expect((await patch({ title: 'Renamed', order: [b.id, a.id] })).status).toBe(200);
      let read = await call('get', author, `/swipe/highlights/${id}`);
      expect((read.body as { title: string; items: { id: string }[] }).title).toBe('Renamed');
      expect((read.body as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([
        b.id,
        a.id,
      ]);
      expect((await patch({ order: [a.id] })).status).toBe(400);
      expect((await patch({})).status).toBe(400);
      expect((await patch({ remove: [a.id] })).status).toBe(200);
      // `a` is in the archive: removing it from the Destacado deletes nothing.
      expect(await exists(a.storageKey)).toBe(true);
      expect((await h.reload(a.id))?.archivedAt).not.toBeNull();
      expect((await patch({ remove: [b.id] })).status).toBe(200);
      expect(await h.reload(b.id)).toMatchObject({ storageKey: null });
      expect(await exists(b.storageKey)).toBe(false);
      read = await call('get', author, `/swipe/highlights/${id}`);
      expect(read.status).toBe(404);
      expect(
        (await call('patch', await h.member(), `/swipe/highlights/${id}`).send({ title: 'x' }))
          .status,
      ).toBe(404);
    });

    it('deletes a Destacado: 204 always, its Flashes fall back to the archive rules and its cover file goes', async () => {
      const author = await h.member();
      const a = await archived(author);
      const b = await h.flash(author, { storageKey: await h.storage.write(await picture()) });
      const res = await call('post', author, '/swipe/highlights').send({
        title: 'Cut',
        flashIds: [a.id, b.id],
        cover: { flashId: b.id, crop: { x: 0, y: 0.2, w: 1, h: 0.5625 } },
      });
      expect(res.status).toBe(201);
      const id = (res.body as { id: string }).id;
      await endedUnarchived(b.id);
      const row = await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id } });
      expect(row.coverKey).not.toBeNull();
      expect(await exists(row.coverKey)).toBe(true);
      expect((await call('delete', author, `/swipe/highlights/${id}`)).status).toBe(204);
      expect((await call('delete', author, `/swipe/highlights/${id}`)).status).toBe(204);
      expect((await call('delete', await h.member(), `/swipe/highlights/${UNKNOWN}`)).status).toBe(
        204,
      );
      expect(await exists(row.coverKey)).toBe(false);
      expect(await exists(a.storageKey)).toBe(true);
      expect(await exists(b.storageKey)).toBe(false);
    });

    it('makes the cover as its own 400x400 file, served with the access of the Destacado', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const id = (
        await call('post', author, '/swipe/highlights').send({
          flashIds: [flash.id],
          cover: { flashId: flash.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
        })
      ).body as { id: string };
      const own = await bin(author, `/swipe/highlights/${id.id}/cover`);
      expect(own.status).toBe(200);
      const meta = await sharp(own.body as Buffer).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([400, 400, 'webp']);
      expect(own.headers['cache-control']).toBe('no-store, private');
      expect((await bin(viewer, `/swipe/highlights/${id.id}/cover`)).status).toBe(200);
      // Too small a crop is a 400 and leaves no file behind.
      const before = (await h.storage.list()).length;
      const small = await call('post', author, '/swipe/highlights').send({
        flashIds: [flash.id],
        cover: { flashId: flash.id, crop: { x: 0, y: 0, w: 0.3, h: 0.2 } },
      });
      expect(small.status).toBe(400);
      expect((await h.storage.list()).length).toBe(before);
      // A cover of a Flash the Destacado does not hold is refused and leaves no file either.
      const other = await h.flash(author, { storageKey: await h.storage.write(await picture()) });
      const mismatch = await call('post', author, '/swipe/highlights').send({
        flashIds: [flash.id],
        cover: { flashId: other.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
      });
      expect(mismatch.status).toBe(409);
      expect((await h.storage.list()).length).toBe(before + 1);
      // Changing the cover deletes the old file.
      const row = await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id: id.id } });
      const patched = await call('patch', author, `/swipe/highlights/${id.id}`).send({
        cover: { flashId: flash.id },
      });
      expect(patched.status).toBe(200);
      expect(await exists(row.coverKey)).toBe(false);
    });
  });

  // ---- Who sees a Destacado ---------------------------------------------------------------------

  describe('who sees a Destacado', () => {
    it('shows a match both, a stranger the DECK one only, and records nothing', async () => {
      const { author, deck, matches, id } = await scene();
      const match = await h.member();
      await h.match(author, match);
      const stranger = await h.member();
      expect(await items(match, id)).toEqual([deck.id, matches.id]);
      expect(await items(stranger, id)).toEqual([deck.id]);
      const read = await call('get', stranger, `/swipe/highlights/${id}`);
      expect(read.body).toMatchObject({ title: 'Both', nickname: author.nickname });
      const first = (read.body as { items: { ageDays: number; ref: string }[] }).items[0];
      expect(first?.ageDays).toBe(1);
      // The reference is there for the report sheet and the removal form.
      expect(first?.ref).toBe(deck.ref);
      // The file of an item: bytes, no store, no referrer, and the MATCHES one is not theirs to read.
      const file = await bin(stranger, `/swipe/highlights/${id}/items/${deck.id}/file`);
      expect(file.status).toBe(200);
      expect(Buffer.compare(file.body as Buffer, deck.bytes)).toBe(0);
      expect(file.headers['cache-control']).toBe('no-store, private');
      expect(file.headers['referrer-policy']).toBe('no-referrer');
      expect((await bin(stranger, `/swipe/highlights/${id}/items/${matches.id}/file`)).status).toBe(
        404,
      );
      expect((await bin(match, `/swipe/highlights/${id}/items/${matches.id}/file`)).status).toBe(
        200,
      );
      expect(
        (await bin(stranger, `/swipe/highlights/${id}/items/${deck.id}/file`, 'head')).status,
      ).toBe(404);
      expect((await bin(stranger, `/swipe/highlights/${id}/items/x/file`)).status).toBe(404);
      // Nobody is listed and nothing is counted.
      expect(
        await h.prisma.swipeFlashView.count({ where: { flashId: { in: [deck.id, matches.id] } } }),
      ).toBe(0);
      expect((await h.reload(deck.id))?.viewCount).toBe(0);
    });

    it('is gone for a blocked pair, in both directions, on the very next read', async () => {
      const { author, deck, id } = await scene();
      const blockedByAuthor = await h.member();
      const blocker = await h.member();
      await h.block(author, blockedByAuthor);
      await h.block(blocker, author);
      expect(await items(blockedByAuthor, id)).toBe(404);
      expect(await items(blocker, id)).toBe(404);
      expect((await bin(blocker, `/swipe/highlights/${id}/items/${deck.id}/file`)).status).toBe(
        404,
      );
      expect((await bin(blocker, `/swipe/highlights/${id}/cover`)).status).toBe(404);
      const later = await h.member();
      expect(await items(later, id)).toEqual([deck.id]);
      await h.block(later, author);
      expect((await bin(later, `/swipe/highlights/${id}/items/${deck.id}/file`)).status).toBe(404);
    });

    it('follows the viewer’s own filters for DECK and the card report of the pair', async () => {
      const { author, id } = await scene();
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { gender: 'WOMAN' },
      });
      const wantsMen = await h.member({ seeking: ['MAN'] });
      const wantsWomen = await h.member({ seeking: ['WOMAN'] });
      const reported = await h.member();
      await h.card(reported, author);
      expect(await items(wantsMen, id)).toBe(404);
      expect(((await items(wantsWomen, id)) as string[]).length).toBe(1);
      expect(await items(reported, id)).toBe(404);
    });

    it('hides everything when its author is suspended, inactive or lost the entry, and hides a Flash that is not EXPIRED with a file', async () => {
      const { author, deck, matches, id } = await scene();
      const viewer = await h.member();
      await h.match(author, viewer);
      await h.prisma.swipeFlash.update({
        where: { id: deck.id },
        data: { status: 'HIDDEN', hiddenCause: 'REPORT' },
      });
      expect(await items(viewer, id)).toEqual([matches.id]);
      await h.prisma.swipeFlash.update({ where: { id: matches.id }, data: { status: 'HELD' } });
      expect(await items(viewer, id)).toBe(404);
      await h.prisma.swipeFlash.updateMany({
        where: { id: { in: [deck.id, matches.id] } },
        data: { status: 'EXPIRED' },
      });
      expect(await items(viewer, id)).toEqual([deck.id, matches.id]);
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { suspendedAt: new Date() },
      });
      expect(await items(viewer, id)).toBe(404);
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { suspendedAt: null },
      });
      expect(await items(viewer, id)).toEqual([deck.id, matches.id]);
      await h.prisma.user.update({ where: { id: author.id }, data: { isActive: false } });
      expect(await items(viewer, id)).toBe(404);
    });

    it('has no circle on the person page when nothing is visible, and counts only what the viewer may see', async () => {
      const { author, deck, id } = await scene();
      const match = await h.member();
      await h.match(author, match);
      const stranger = await h.member();
      const page = async (who: Person) =>
        (await call('get', who, `/swipe/people/${author.nickname}`)).body as {
          flashHighlights?: { id: string; title: string; count: number }[];
        };
      expect((await page(match)).flashHighlights).toEqual([{ id, title: 'Both', count: 2 }]);
      expect((await page(stranger)).flashHighlights).toEqual([{ id, title: 'Both', count: 1 }]);
      expect((await page(author)).flashHighlights).toEqual([{ id, title: 'Both', count: 2 }]);
      await h.prisma.swipeFlash.update({ where: { id: deck.id }, data: { audience: 'MATCHES' } });
      expect((await page(stranger)).flashHighlights).toEqual([]);
    });

    it('is read by the stranger only with the entry, and by its author at any time', async () => {
      const { author, id } = await scene();
      const notEntered = await h.member({ entered: false });
      const oldTerms = await h.member({ terms: '2026-12-01.2' });
      const suspended = await h.member({ suspended: true });
      expect((await call('get', notEntered, `/swipe/highlights/${id}`)).status).toBe(409);
      expect((await call('get', oldTerms, `/swipe/highlights/${id}`)).status).toBe(409);
      expect((await call('get', suspended, `/swipe/highlights/${id}`)).status).toBe(403);
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { suspendedAt: new Date() },
      });
      expect((await call('get', author, `/swipe/highlights/${id}`)).status).toBe(200);
      expect((await call('get', author, '/swipe/highlights/mine')).status).toBe(200);
      const anyone = await h.member();
      expect((await call('get', anyone, `/swipe/highlights/${UNKNOWN}`)).status).toBe(404);
      expect((await call('get', anyone, '/swipe/highlights/nope')).status).toBe(404);
    });

    it('is hidden by the team for everybody but its author, who is told', async () => {
      const { author, id } = await scene();
      const viewer = await h.member();
      expect(((await items(viewer, id)) as string[]).length).toBe(1);
      expect((await call('post', viewer, `/admin/swipe/highlights/${id}/hide`)).status).toBe(403);
      expect((await call('post', admin, `/admin/swipe/highlights/${id}/hide`)).status).toBe(204);
      expect((await call('post', admin, `/admin/swipe/highlights/${UNKNOWN}/hide`)).status).toBe(
        404,
      );
      expect(await items(viewer, id)).toBe(404);
      expect((await bin(viewer, `/swipe/highlights/${id}/cover`)).status).toBe(404);
      expect(((await items(author, id)) as string[]).length).toBe(2);
      const page = await call('get', viewer, `/swipe/people/${author.nickname}`);
      expect((page.body as { flashHighlights?: unknown[] }).flashHighlights ?? []).toEqual([]);
      expect(await h.prisma.swipeModerationNotice.count({ where: { userId: author.id } })).toBe(1);
    });

    it('hides a cover whose Flash the viewer may not see, and the Destacado still opens', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const matches = await archived(author, { audience: 'MATCHES' });
      const deck = await archived(author);
      const id = (
        await call('post', author, '/swipe/highlights').send({
          flashIds: [matches.id, deck.id],
          cover: { flashId: matches.id },
        })
      ).body as { id: string };
      expect((await bin(stranger, `/swipe/highlights/${id.id}/cover`)).status).toBe(404);
      expect((await bin(author, `/swipe/highlights/${id.id}/cover`)).status).toBe(200);
      expect(await items(stranger, id.id)).toEqual([deck.id]);
    });
  });

  // ---- Moderation -------------------------------------------------------------------------------

  describe('moderation of an archived or highlighted Flash', () => {
    it('hides it at once for a MINOR report, for everybody, keeping its archive date', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const other = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id], 'Hot');
      const before = await h.reload(flash.id);
      expect((await report(viewer, id, flash.id, { reason: 'MINOR' })).status).toBe(204);
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({ status: 'HIDDEN', hiddenCause: 'REPORT' });
      expect(row?.archivedAt).toEqual(before?.archivedAt);
      expect(row?.storageKey).toBe(flash.storageKey);
      expect((await call('get', other, `/swipe/highlights/${id}`)).status).toBe(404);
      expect((await bin(other, `/swipe/highlights/${id}/items/${flash.id}/file`)).status).toBe(404);
      expect(
        await h.prisma.swipeModerationNotice.count({
          where: { userId: author.id, kind: 'FLASH_HIDDEN' },
        }),
      ).toBe(1);
      expect(
        await h.prisma.swipeReport.count({ where: { flashId: flash.id, status: 'OPEN' } }),
      ).toBe(1);
      // The jobs do not turn a hidden ended Flash into a held one or delete it.
      await life.expireFlashes(new Date(Date.now() + 60 * DAY));
      await life.flashCatchUp(new Date(Date.now() + 120 * DAY));
      expect(await h.reload(flash.id)).toMatchObject({
        status: 'HIDDEN',
        storageKey: flash.storageKey,
      });
    });

    it('leaves a kept Flash EXPIRED and visible under a non-serious report, which waits in the team queue', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      expect((await report(viewer, id, flash.id, { reason: 'SPAM' })).status).toBe(204);
      expect(await h.reload(flash.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: flash.storageKey,
      });
      expect(
        await h.prisma.swipeReport.count({ where: { flashId: flash.id, status: 'OPEN' } }),
      ).toBe(1);
      // The jobs do not hold or delete it, and a stranger still sees it in the Destacado.
      await life.expireFlashes();
      await life.flashCatchUp();
      // Not even a settle of its file (what the jobs and a delete run) turns it into a hold.
      await h.app.get(SwipeFlashLifeRepository).settle(flash.id, { kind: 'FILE' });
      expect((await h.reload(flash.id))?.status).toBe('EXPIRED');
      expect(await exists(flash.storageKey)).toBe(true);
      expect(await items(await h.member(), id)).toEqual([flash.id]);
      // The reporter alone no longer sees it.
      expect(await items(viewer, id)).toBe(404);
      // The team's queue lists the report.
      const queue = await call('get', admin, '/admin/swipe/reports?status=OPEN');
      expect(JSON.stringify(queue.body)).toContain(flash.ref);
    });

    it('gives an archived Flash its file back in the archive when the case is dismissed, never deleting it', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      await report(viewer, id, flash.id, { reason: 'SPAM' });
      // A takedown (a formal request) holds it, and the dismissal brings it back.
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: { status: 'HELD' } });
      const open = await h.prisma.swipeReport.findFirstOrThrow({ where: { flashId: flash.id } });
      expect((await call('post', admin, `/admin/swipe/reports/${open.id}/dismiss`)).status).toBe(
        204,
      );
      expect(await h.reload(flash.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: flash.storageKey,
      });
      expect((await h.reload(flash.id))?.archivedAt).not.toBeNull();
      expect(await exists(flash.storageKey)).toBe(true);
      // The release by the team does the same for a hold with no case.
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: { status: 'HELD' } });
      expect((await call('post', admin, `/admin/swipe/flashes/${flash.id}/release`)).status).toBe(
        204,
      );
      expect(await exists(flash.storageKey)).toBe(true);
    });

    it('does not release an archived Flash by the clock: its undecided report waits for the team', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const old = new Date(Date.now() - 100 * DAY);
      const flash = await archived(author, {
        endedAt: old,
        expiresAt: old,
        createdAt: new Date(old.getTime() - DAY),
      });
      const plain = await h.flash(author, {
        status: 'HELD',
        endedAt: old,
        expiresAt: old,
        createdAt: new Date(old.getTime() - DAY),
      });
      const id = await highlight(author, [flash.id]);
      await report(viewer, id, flash.id, { reason: 'SPAM' });
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: { status: 'HELD' } });
      await h.prisma.swipeReport.create({
        data: {
          reporterId: viewer.id,
          reportedId: author.id,
          flashId: plain.id,
          about: 'FLASH',
          reason: 'SPAM',
          transcript: [],
        },
      });
      await life.flashCatchUp();
      expect(await h.reload(flash.id)).toMatchObject({
        status: 'HELD',
        storageKey: flash.storageKey,
      });
      expect(
        await h.prisma.swipeReport.count({ where: { flashId: flash.id, status: 'OPEN' } }),
      ).toBe(1);
      // A Flash nobody keeps still follows the 90-day rule of today.
      expect(
        await h.prisma.swipeReport.count({ where: { flashId: plain.id, status: 'EXPIRED' } }),
      ).toBe(1);
    });

    it('lets the team restore it as EXPIRED with its archive, never LIVE, and dismissing a report does the same', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      const archivedAt = (await h.reload(flash.id))?.archivedAt;
      await report(viewer, id, flash.id, { reason: 'MINOR' });
      const open = await h.prisma.swipeReport.findFirstOrThrow({ where: { flashId: flash.id } });
      expect((await call('post', admin, `/admin/swipe/flashes/${flash.id}/restore`)).status).toBe(
        409,
      );
      expect((await call('post', admin, `/admin/swipe/reports/${open.id}/dismiss`)).status).toBe(
        204,
      );
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({
        status: 'EXPIRED',
        hiddenCause: null,
        storageKey: flash.storageKey,
      });
      expect(row?.archivedAt).toEqual(archivedAt);
      expect((await call('get', await h.member(), `/swipe/highlights/${id}`)).status).toBe(200);
      // Hidden again by the team's own restore path: report, close the case by an action, restore.
      const second = await archived(author);
      const id2 = await highlight(author, [second.id]);
      await report(viewer, id2, second.id, { reason: 'MINOR' });
      const open2 = await h.prisma.swipeReport.findFirstOrThrow({ where: { flashId: second.id } });
      await h.prisma.swipeReport.update({ where: { id: open2.id }, data: { status: 'ACTIONED' } });
      expect((await call('post', admin, `/admin/swipe/flashes/${second.id}/restore`)).status).toBe(
        204,
      );
      expect(await h.reload(second.id)).toMatchObject({ status: 'EXPIRED', hiddenCause: null });
    });

    it('is cleared by a removal: the archive, the Destacados and a cover cut from it', async () => {
      const author = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const keep = await archived(author);
      const created = await call('post', author, '/swipe/highlights').send({
        flashIds: [flash.id, keep.id],
        cover: { flashId: flash.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
      });
      expect(created.status).toBe(201);
      const id = (created.body as { id: string }).id;
      const cover = (await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id } })).coverKey;
      const removed = await call('post', admin, `/admin/swipe/flashes/${flash.id}/remove`).send({
        reason: 'test',
      });
      expect(removed.status).toBe(204);
      expect(await h.reload(flash.id)).toMatchObject({
        status: 'REMOVED',
        archivedAt: null,
        storageKey: null,
      });
      expect(await h.prisma.swipeHighlightItem.count({ where: { flashId: flash.id } })).toBe(0);
      const row = await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id } });
      expect([row.coverFlashId, row.coverKey, row.coverBytes]).toEqual([null, null, null]);
      // The cover file has no row now: the orphan sweep deletes it.
      await life.sweepOrphans(new Date(Date.now() + 3 * HOUR));
      expect(await exists(cover)).toBe(false);
      expect(await exists(keep.storageKey)).toBe(true);
    });

    it('reports only what the viewer may see now, once, and hides it for the reporter', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const blocked = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      await h.block(author, blocked);
      expect((await report(blocked, id, flash.id, { reason: 'SPAM' })).status).toBe(404);
      expect((await report(author, id, flash.id, { reason: 'SPAM' })).status).toBe(404);
      expect((await report(viewer, id, UNKNOWN, { reason: 'SPAM' })).status).toBe(404);
      expect((await report(viewer, id, flash.id, { reason: 'NOPE' })).status).toBe(400);
      expect((await report(viewer, id, flash.id, { reason: 'SPAM', block: true })).status).toBe(
        204,
      );
      expect(
        await h.prisma.swipeBlock.count({ where: { blockerId: viewer.id, blockedId: author.id } }),
      ).toBe(1);
      expect((await report(viewer, id, flash.id, { reason: 'SPAM' })).status).toBe(404);
    });

    it('blocks the author from a Destacado without a served view, and repeats as 204', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      expect((await block(viewer, { highlightId: UNKNOWN })).status).toBe(404);
      expect((await block(author, { highlightId: id })).status).toBe(404);
      expect((await block(viewer, { highlightId: id, flashId: flash.id })).status).toBe(400);
      expect((await block(viewer, {})).status).toBe(400);
      expect((await block(viewer, { highlightId: id })).status).toBe(204);
      expect(
        await h.prisma.swipeBlock.count({ where: { blockerId: viewer.id, blockedId: author.id } }),
      ).toBe(1);
      expect((await block(viewer, { highlightId: id })).status).toBe(204);
      const nobody = await h.member();
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: { audience: 'MATCHES' } });
      expect((await block(nobody, { highlightId: id })).status).toBe(404);
    });
  });

  // ---- Export and deletion ----------------------------------------------------------------------

  describe('the export and the deletion', () => {
    it('exports the archive, the Destacados and the switch, never a file or another person’s id', async () => {
      const author = await h.member();
      const flash = await archived(author);
      await highlight(author, [flash.id], 'Memories');
      const res = await call('get', author, '/auth/me/export');
      expect(res.status).toBe(200);
      const swipe = (
        res.body as {
          swipe: {
            profile: { keepArchive: boolean };
            archive: unknown[];
            flashHighlights: unknown[];
          };
        }
      ).swipe;
      expect(swipe.profile.keepArchive).toBe(true);
      expect(swipe.archive).toEqual([
        expect.objectContaining({
          ref: flash.ref,
          viewMode: 'WINDOW',
          audience: 'DECK',
          flashHighlights: ['Memories'],
        }),
      ]);
      expect(swipe.flashHighlights).toEqual([
        expect.objectContaining({ title: 'Memories', position: 0, flashRefs: [flash.ref] }),
      ]);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(flash.storageKey ?? 'no-key');
      expect(text).not.toContain(flash.id);
    });

    it('deletes the archive, the Destacados and their files with the account', async () => {
      const author = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const created = await call('post', author, '/swipe/highlights').send({
        flashIds: [flash.id],
        cover: { flashId: flash.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
      });
      const id = (created.body as { id: string }).id;
      const cover = (await h.prisma.swipeHighlight.findUniqueOrThrow({ where: { id } })).coverKey;
      expect(await exists(cover)).toBe(true);
      // The real path: DELETE /auth/me with the password, which detaches cases and cascades.
      const password = 'Correct-Horse-12345';
      await h.prisma.user.update({
        where: { id: author.id },
        data: { passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
      });
      vi.spyOn(h.app.get(MailService), 'send').mockResolvedValue(undefined);
      expect((await call('delete', author, '/auth/me').send({ password })).status).toBe(204);
      expect(await h.prisma.user.count({ where: { id: author.id } })).toBe(0);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      expect(await h.prisma.swipeFlash.count({ where: { id: flash.id } })).toBe(0);
      // The sweep that follows an account's deletion removes the files nothing points to.
      await life.sweepOrphans(new Date(Date.now() + 3 * HOUR));
      expect(await exists(flash.storageKey)).toBe(false);
      expect(await exists(cover)).toBe(false);
    });

    it('keeps a cover file the sweep finds referenced', async () => {
      const author = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const created = await call('post', author, '/swipe/highlights').send({
        flashIds: [flash.id],
        cover: { flashId: flash.id, crop: { x: 0, y: 0.1, w: 1, h: 0.5625 } },
      });
      const cover = (
        await h.prisma.swipeHighlight.findUniqueOrThrow({
          where: { id: (created.body as { id: string }).id },
        })
      ).coverKey;
      await life.sweepOrphans(new Date(Date.now() + 3 * HOUR));
      expect(await exists(cover)).toBe(true);
      expect(await exists(flash.storageKey)).toBe(true);
    });
  });

  // ---- The locks --------------------------------------------------------------------------------

  // ---- The review's fixes -----------------------------------------------------------------------

  describe('a serious report and the copies a Destacado alone keeps', () => {
    it('hides a copy of the picture kept only by a Destacado, as it hides an archived one', async () => {
      const author = await h.member();
      const viewer = await h.member();
      await call('patch', author, '/swipe/profile').send({ keepArchive: false });
      const live = await h.flash(author);
      await h.serve(viewer, live.id);
      const byItem = await h.flash(author);
      await highlight(author, [byItem.id]);
      await endedUnarchived(byItem.id);
      const inArchive = await archived(author);
      const nobodyKeeps = await h.flash(author, {
        status: 'EXPIRED',
        expiresAt: new Date(Date.now() - 6 * HOUR),
        endedAt: new Date(Date.now() - 6 * HOUR),
      });
      const res = await call('post', viewer, '/swipe/reports').send({
        flashId: live.id,
        reason: 'MINOR',
      });
      expect(res.status).toBe(204);
      expect((await h.reload(live.id))?.status).toBe('HIDDEN');
      expect((await h.reload(byItem.id))?.status).toBe('HIDDEN');
      expect((await h.reload(inArchive.id))?.status).toBe('HIDDEN');
      expect((await h.reload(nobodyKeeps.id))?.status).toBe('EXPIRED');
    });
  });

  describe('appeals and the team’s unhide', () => {
    it('brings an archived Flash back as EXPIRED with its archive, never LIVE', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      await report(viewer, id, flash.id, { reason: 'MINOR' });
      await h.prisma.swipeReport.updateMany({
        where: { flashId: flash.id },
        data: { status: 'ACTIONED' },
      });
      const archivedAt = (await h.reload(flash.id))?.archivedAt;
      const notice = await h.prisma.swipeModerationNotice.findFirstOrThrow({
        where: { userId: author.id, kind: 'FLASH_HIDDEN' },
      });
      const appeal = await call('post', author, '/swipe/appeals').send({
        noticeId: notice.id,
        message: 'It was not',
      });
      expect(appeal.status).toBe(201);
      const open = await h.prisma.swipeAppeal.findFirstOrThrow({ where: { noticeId: notice.id } });
      expect(
        (await call('post', admin, `/admin/swipe/appeals/${open.id}/accept`).send({})).status,
      ).toBe(204);
      const row = await h.reload(flash.id);
      expect(row).toMatchObject({
        status: 'EXPIRED',
        hiddenCause: null,
        storageKey: flash.storageKey,
      });
      expect(row?.endedAt).not.toBeNull();
      expect(row?.archivedAt).toEqual(archivedAt);
    });

    it('shows a Destacado the team hid again when the appeal is accepted, and by the unhide route', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await archived(author);
      const id = await highlight(author, [flash.id]);
      expect((await call('post', admin, `/admin/swipe/highlights/${id}/hide`)).status).toBe(204);
      expect(await items(viewer, id)).toBe(404);
      const notice = await h.prisma.swipeModerationNotice.findFirstOrThrow({
        where: { userId: author.id },
      });
      expect(notice.highlightId).toBe(id);
      await call('post', author, '/swipe/appeals').send({ noticeId: notice.id, message: 'Please' });
      const open = await h.prisma.swipeAppeal.findFirstOrThrow({ where: { noticeId: notice.id } });
      await call('post', admin, `/admin/swipe/appeals/${open.id}/accept`).send({});
      expect(await items(viewer, id)).toEqual([flash.id]);
      // The unhide route: admin only, 404 for nothing, audited, the author told.
      await call('post', admin, `/admin/swipe/highlights/${id}/hide`);
      expect(await items(viewer, id)).toBe(404);
      expect((await call('post', viewer, `/admin/swipe/highlights/${id}/unhide`)).status).toBe(403);
      expect((await call('post', admin, `/admin/swipe/highlights/${UNKNOWN}/unhide`)).status).toBe(
        404,
      );
      expect((await call('post', admin, `/admin/swipe/highlights/${id}/unhide`)).status).toBe(204);
      expect(await items(viewer, id)).toEqual([flash.id]);
      expect(
        await h.prisma.activityLog.count({
          where: { action: 'swipe.highlight_unhidden', targetId: id },
        }),
      ).toBe(1);
      expect(
        await h.prisma.swipeModerationNotice.count({
          where: { userId: author.id, kind: 'FLASH_RESTORED' },
        }),
      ).toBe(1);
    });
  });

  describe('the capacity', () => {
    it('says on the archive page and in the admin overview when saving is paused', async () => {
      const author = await h.member();
      await archived(author);
      const config = h.app.get(AppConfigService);
      h.app.get(SwipeArchiveRepository).forget();
      const open = await call('get', author, '/swipe/archive');
      expect(open.body).toMatchObject({ paused: false, pausedReason: null });
      vi.spyOn(config, 'swipeArchiveMaxBytes', 'get').mockReturnValue(1);
      h.app.get(SwipeArchiveRepository).forget();
      const spent = await call('get', author, '/swipe/archive');
      expect(spent.body).toMatchObject({ paused: true, pausedReason: 'CAP' });
      const overview = await call('get', admin, '/admin/swipe/overview');
      expect(overview.body).toMatchObject({
        archive: { maxBytes: 1, paused: true, usedBytes: expect.any(Number) },
      });
    });

    it('stays exact within the minute: a second Flash ending right after the first does not overshoot', async () => {
      const author = await h.member();
      const repo = h.app.get(SwipeArchiveRepository);
      repo.forget();
      const used = await repo.usedBytes(h.prisma, Date.now() + 10 * DAY);
      repo.forget();
      vi.spyOn(h.app.get(AppConfigService), 'swipeArchiveMaxBytes', 'get').mockReturnValue(
        used + 1500,
      );
      const first = await due(author, { expiresAt: new Date(Date.now() - 3 * HOUR) });
      const second = await due(author, { expiresAt: new Date(Date.now() - 2 * HOUR) });
      await life.expireFlashes();
      expect((await h.reload(first.id))?.archivedAt).not.toBeNull();
      expect(await h.reload(second.id)).toMatchObject({ archivedAt: null, storageKey: null });
    });

    it('checks the capacity when only the cover crop changes, and the Flash is the author’s own', async () => {
      const author = await h.member();
      const stranger = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const foreign = await archived(stranger, {
        storageKey: await h.storage.write(await picture()),
      });
      const id = await highlight(author, [flash.id]);
      const crop = { x: 0, y: 0.1, w: 1, h: 0.5625 };
      const files = async () => (await h.storage.list()).length;
      const before = await files();
      const repo = h.app.get(SwipeArchiveRepository);
      repo.forget();
      const used = await repo.usedBytes(h.prisma, Date.now() + 10 * DAY);
      repo.forget();
      vi.spyOn(h.app.get(AppConfigService), 'swipeArchiveMaxBytes', 'get').mockReturnValue(
        used + 10,
      );
      const full = await call('patch', author, `/swipe/highlights/${id}`).send({
        cover: { flashId: flash.id, crop },
      });
      expect(full.status).toBe(507);
      expect(await files()).toBe(before);
      vi.restoreAllMocks();
      h.arrange();
      repo.forget();
      const foreignCover = await call('patch', author, `/swipe/highlights/${id}`).send({
        cover: { flashId: foreign.id, crop },
      });
      expect(foreignCover.status).toBe(409);
      expect(await files()).toBe(before);
      expect(
        (
          await call('patch', author, `/swipe/highlights/${id}`).send({
            cover: { flashId: flash.id, crop },
          })
        ).status,
      ).toBe(200);
    });

    it('deletes the whole archive in bounded calls, saying when there is more', async () => {
      const author = await h.member();
      await h.prisma.swipeFlash.createMany({
        data: Array.from({ length: 205 }, () => ({
          ref: `FB${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: author.id,
          width: 3,
          height: 4,
          hash: 'a5a5a5a5a5a5a5a5',
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'EXPIRED' as const,
          createdAt: new Date(Date.now() - 30 * HOUR),
          expiresAt: new Date(Date.now() - 6 * HOUR),
          endedAt: new Date(Date.now() - 6 * HOUR),
          archivedAt: new Date(Date.now() - 5 * HOUR),
        })),
      });
      expect((await whole(author, { confirm: 'DELETE_ARCHIVE' })).body).toEqual({
        deleted: 200,
        more: true,
      });
      expect((await whole(author, { confirm: 'DELETE_ARCHIVE' })).body).toEqual({
        deleted: 5,
        more: false,
      });
    });
  });

  describe('an emptied Destacado goes, with its cover, on every path', () => {
    it('when the single archive delete takes its last Flash', async () => {
      const author = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const { id, key } = await cropped(author, flash);
      expect((await call('delete', author, `/swipe/archive/${flash.id}`)).status).toBe(204);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      expect(await exists(key)).toBe(false);
    });

    it('when the author deletes the Flash', async () => {
      const author = await h.member();
      const flash = await h.flash(author, { storageKey: await h.storage.write(await picture()) });
      const { id, key } = await cropped(author, flash);
      expect((await h.del(author, flash.id)).status).toBe(204);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      expect(await exists(key)).toBe(false);
    });

    it('when the team removes the Flash', async () => {
      const author = await h.member();
      const flash = await archived(author, { storageKey: await h.storage.write(await picture()) });
      const { id, key } = await cropped(author, flash);
      const removed = await call('post', admin, `/admin/swipe/flashes/${flash.id}/remove`).send({
        reason: 'test',
      });
      expect(removed.status).toBe(204);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      await life.sweepOrphans(new Date(Date.now() + 3 * HOUR));
      expect(await exists(key)).toBe(false);
    });
  });

  describe('a patch that empties a Destacado', () => {
    it('deletes it with its cover and answers { deleted: true }', async () => {
      const author = await h.member();
      const flash = await h.flash(author, { storageKey: await h.storage.write(await picture()) });
      const { id, key } = await cropped(author, flash);
      expect(await exists(key)).toBe(true);
      const res = await call('patch', author, `/swipe/highlights/${id}`).send({
        remove: [flash.id],
      });
      expect([res.status, res.body]).toEqual([200, { id, deleted: true }]);
      expect(await h.prisma.swipeHighlight.count({ where: { id } })).toBe(0);
      expect(await exists(key)).toBe(false);
      // A change that leaves a Flash in it deletes nothing.
      const a = await h.flash(author);
      const b = await h.flash(author);
      const keep = await highlight(author, [a.id, b.id]);
      const partly = await call('patch', author, `/swipe/highlights/${keep}`).send({
        remove: [a.id],
      });
      expect(partly.body).toEqual({ id: keep, deleted: false });
    });
  });

  describe('what the admin panel reads about a kept Flash', () => {
    it('lists the Destacados of a hidden Flash with their id, name and hidden mark, for admins only', async () => {
      const author = await h.member();
      const flash = await archived(author, { status: 'HIDDEN', hiddenCause: 'REPORT' });
      const id = (
        await h.prisma.swipeHighlight.create({
          data: { ownerId: author.id, title: 'Trips', hiddenByTeam: true },
        })
      ).id;
      await h.prisma.swipeHighlightItem.create({ data: { highlightId: id, flashId: flash.id } });
      const res = await call('get', admin, '/admin/swipe/flashes?status=hidden');
      expect(res.status).toBe(200);
      const row = (res.body as { items: { id: string; highlights: unknown[] }[] }).items.find(
        (item) => item.id === flash.id,
      );
      expect(row?.highlights).toEqual([{ id, title: 'Trips', hiddenByTeam: true }]);
      expect((await call('get', author, '/admin/swipe/flashes?status=hidden')).status).toBe(403);
    });

    it('adds the archive mark and the Destacados to the Flash of a report, in one read', async () => {
      const author = await h.member();
      const reporter = await h.member();
      const flash = await archived(author);
      const plain = await h.flash(author, { status: 'EXPIRED', storageKey: null });
      const id = await highlight(author, [flash.id], 'Trips');
      const make = (flashId: string) =>
        h.prisma.swipeReport.create({
          data: {
            reporterId: reporter.id,
            reportedId: author.id,
            flashId,
            about: 'FLASH',
            reason: 'SPAM',
            transcript: [],
          },
        });
      const kept = await make(flash.id);
      const bare = await make(plain.id);
      const res = await call('get', admin, '/admin/swipe/reports?status=OPEN');
      expect(res.status).toBe(200);
      const rows = (res.body as { items: { id: string; flash: Record<string, unknown> | null }[] })
        .items;
      expect(rows.find((r) => r.id === kept.id)?.flash).toMatchObject({
        id: flash.id,
        status: 'EXPIRED',
        archived: true,
        highlights: [{ id, title: 'Trips', hiddenByTeam: false }],
        // What was there before stays.
        ref: flash.ref,
        hasFile: true,
      });
      expect(rows.find((r) => r.id === bare.id)?.flash).toMatchObject({
        archived: false,
        highlights: [],
      });
      expect((await call('get', author, '/admin/swipe/reports?status=OPEN')).status).toBe(403);
    });
  });

  describe('the locks', () => {
    it('makes a Destacado wait for a Flash that is being changed, and reads it again under the lock', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      // Another request in flight hides the Flash and has not committed yet.
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'HIDDEN', hiddenCause: 'TEAM' },
        });
      });
      const pending = call('post', author, '/swipe/highlights')
        .send({ flashIds: [flash.id] })
        .then((res) => res);
      expect(await h.doneOrBlocked(pending)).toBe('blocked');
      held.release();
      await held.finished;
      const res = await pending;
      expect(res.status).toBe(409);
      expect((res.body as { code: string }).code).toBe('HIGHLIGHT_NOT_KEPT');
      expect(await h.prisma.swipeHighlight.count({ where: { ownerId: author.id } })).toBe(0);
    });

    it('settles an ending Flash after a Destacado that holds its row, and keeps the file for the item', async () => {
      const author = await h.member();
      await call('patch', author, '/swipe/profile').send({ keepArchive: false });
      const flash = await h.flash(author);
      const id = await highlight(author, [flash.id]);
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { expiresAt: new Date(Date.now() - HOUR) },
      });
      const repo = h.app.get(SwipeFlashLifeRepository);
      // Ended with the archive off: it is the item alone that keeps the file, never a race with it.
      const settled = await Promise.all([
        repo.settle(flash.id, { kind: 'END', trigger: 'TIME' }),
        repo.settle(flash.id, { kind: 'FILE' }),
      ]);
      expect(settled.map((one) => one.removeKey)).toEqual([null, null]);
      expect(await h.reload(flash.id)).toMatchObject({
        archivedAt: null,
        storageKey: flash.storageKey,
      });
      expect(await h.prisma.swipeHighlightItem.count({ where: { highlightId: id } })).toBe(1);
    });
  });
});
