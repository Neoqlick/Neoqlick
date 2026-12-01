import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SwipeFlashLifeRepository } from '../src/modules/swipe/swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { JOB_BATCH, JOB_MAX_BATCHES } from '../src/modules/swipe/swipe-flash.rules.js';
import { bootFlash, HOUR, type FlashData, type FlashHarness } from './flash-harness.js';

const past = () => new Date(Date.now() - 2 * HOUR);
const future = () => new Date(Date.now() + 10 * HOUR);

/**
 * The phase of `expireFlashes` that deletes the views of Flashes that ended (design flash-v3, 3.7
 * and the last row of 3.2): which Flashes, in batches, skipping what somebody holds, and never
 * throwing.
 */
describe('Flash: the views of what ended (e2e)', () => {
  let h: FlashHarness;
  let life: SwipeFlashLifeService;
  let repository: SwipeFlashLifeRepository;

  beforeAll(async () => {
    h = await bootFlash();
    life = h.app.get(SwipeFlashLifeService);
    repository = h.app.get(SwipeFlashLifeRepository);
    await h.setStage('FLASH', 'EVERYONE');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  /** A Flash in the given state, and a view of somebody on it. */
  async function viewed(data: FlashData, viewRow: { reportedAt?: Date } = {}) {
    const owner = await h.member();
    const viewer = await h.member();
    const flash = await h.flash(owner, { file: false, ...data });
    await h.prisma.swipeFlashView.create({
      data: {
        flashId: flash.id,
        viewerId: viewer.id,
        servedAt: new Date(),
        listed: true,
        ...viewRow,
      },
    });
    return { flash, viewer };
  }

  const views = (flashId: string) => h.prisma.swipeFlashView.count({ where: { flashId } });

  describe('which Flashes lose their views', () => {
    const CELLS: { name: string; data: FlashData; gone: boolean }[] = [
      { name: 'LIVE, in time', data: { status: 'LIVE', expiresAt: future() }, gone: false },
      {
        name: 'LIVE, past its time and no job yet',
        data: { status: 'LIVE', expiresAt: past() },
        gone: true,
      },
      {
        name: 'EXPIRED before its time (the author deleted it)',
        data: { status: 'EXPIRED', expiresAt: future(), endReason: 'AUTHOR', endedAt: new Date() },
        gone: true,
      },
      {
        name: 'EXPIRED by the team, in time',
        data: { status: 'EXPIRED', expiresAt: future(), endReason: 'TEAM', endedAt: new Date() },
        gone: true,
      },
      {
        name: 'EXPIRED by its time',
        data: { status: 'EXPIRED', expiresAt: past(), endReason: 'TIME', endedAt: past() },
        gone: true,
      },
      {
        name: 'HIDDEN by a report, in time',
        data: { status: 'HIDDEN', hiddenCause: 'REPORT', expiresAt: future() },
        gone: false,
      },
      {
        name: 'HIDDEN, past its time',
        data: { status: 'HIDDEN', hiddenCause: 'REPORT', expiresAt: past() },
        gone: true,
      },
      {
        name: 'HELD with a case, in time',
        data: { status: 'HELD', hiddenCause: 'REPORT', expiresAt: future() },
        gone: false,
      },
      {
        name: 'HELD after the author ended it',
        data: { status: 'HELD', expiresAt: future(), endReason: 'AUTHOR', endedAt: new Date() },
        gone: true,
      },
      {
        name: 'HELD after the author lost standing',
        data: { status: 'HELD', expiresAt: future(), endReason: 'STANDING', endedAt: new Date() },
        gone: true,
      },
      {
        name: 'HELD by a suspension, in time',
        data: { status: 'HELD', hiddenCause: 'SUSPENSION', expiresAt: future() },
        gone: false,
      },
      {
        name: 'HELD, past its time',
        data: { status: 'HELD', hiddenCause: 'REPORT', expiresAt: past(), endReason: 'TIME' },
        gone: true,
      },
      {
        name: 'HELD by the team, in time',
        data: { status: 'HELD', hiddenCause: 'TEAM', expiresAt: future(), endReason: 'TEAM' },
        gone: false,
      },
      {
        name: 'REMOVED by the team, in time',
        data: { status: 'REMOVED', expiresAt: future(), endReason: 'TEAM', endedAt: new Date() },
        gone: false,
      },
      { name: 'REMOVED, in time', data: { status: 'REMOVED', expiresAt: future() }, gone: false },
      {
        name: 'REMOVED, past its time',
        data: { status: 'REMOVED', expiresAt: past() },
        gone: true,
      },
    ];

    it.each(CELLS)('$name', async ({ data, gone }) => {
      const { flash } = await viewed(data);
      const deleted = await repository.deleteEndedViews(new Date(), JOB_BATCH);
      expect([await views(flash.id), deleted]).toEqual(gone ? [0, 1] : [1, 0]);
    });

    it('takes a reported view with the rest: nothing is left of an ended Flash', async () => {
      const { flash } = await viewed(
        { status: 'EXPIRED', expiresAt: past(), endReason: 'TIME' },
        { reportedAt: new Date() },
      );
      expect(await repository.deleteEndedViews(new Date(), JOB_BATCH)).toBe(1);
      expect(await views(flash.id)).toBe(0);
    });

    it('leaves the views of a Flash that lives while it takes those of one that ended', async () => {
      const alive = await viewed({ status: 'LIVE', expiresAt: future() });
      const ended = await viewed({ status: 'EXPIRED', expiresAt: future(), endReason: 'AUTHOR' });
      const counts = await life.expireFlashes();
      expect(counts.views).toBe(1);
      expect([await views(alive.flash.id), await views(ended.flash.id)]).toEqual([1, 0]);
    });

    it('goes with the whole life of a Flash: opened, served, deleted by the author, and then the job', async () => {
      const owner = await h.member();
      const viewer = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      expect(await views(flash.id)).toBe(1);
      expect((await h.del(owner, flash.id)).status).toBe(204);
      // At once nobody can open it; the views wait for the job, which is not what hides them.
      expect((await h.open(viewer, flash.id)).status).toBe(404);
      expect((await life.expireFlashes()).views).toBe(1);
      expect(await views(flash.id)).toBe(0);
    });
  });

  describe('in batches', () => {
    it('deletes at most a batch for each of the batches of a run, and the next run takes the rest', async () => {
      const owner = await h.member();
      const viewer = await h.member();
      const total = JOB_BATCH * JOB_MAX_BATCHES + 7;
      const rows = await h.prisma.swipeFlash.createManyAndReturn({
        data: Array.from({ length: total }, (_, i) => ({
          ref: `FB${i.toString(36).padStart(8, '0').toUpperCase()}${h.tag.slice(0, 2)}`.slice(
            0,
            12,
          ),
          ownerId: owner.id,
          width: 1,
          height: 1,
          hash: 'a5a5a5a5a5a5a5a5',
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'EXPIRED' as const,
          endReason: 'AUTHOR' as const,
          createdAt: new Date(Date.now() - 20 * HOUR + i),
          expiresAt: future(),
        })),
        select: { id: true },
      });
      await h.prisma.swipeFlashView.createMany({
        data: rows.map((row) => ({ flashId: row.id, viewerId: viewer.id })),
      });
      const mine = { viewerId: viewer.id };
      const first = await life.expireFlashes();
      expect(first.views).toBe(JOB_BATCH * JOB_MAX_BATCHES);
      expect(await h.prisma.swipeFlashView.count({ where: mine })).toBe(7);
      const second = await life.expireFlashes();
      expect(second.views).toBe(7);
      expect(await h.prisma.swipeFlashView.count({ where: mine })).toBe(0);
      // Nothing to do: nothing counted.
      expect((await life.expireFlashes()).views).toBeUndefined();
    });

    it('stops at a batch that is not full, and runs one more when it is exactly full', async () => {
      const spy = vi.spyOn(repository, 'deleteEndedViews');
      await life.expireFlashes();
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      spy.mockResolvedValueOnce(JOB_BATCH).mockResolvedValueOnce(0);
      expect((await life.expireFlashes()).views).toBe(JOB_BATCH);
      expect(spy).toHaveBeenCalledTimes(2);
      spy.mockClear();
      spy.mockResolvedValue(JOB_BATCH);
      expect((await life.expireFlashes()).views).toBe(JOB_BATCH * JOB_MAX_BATCHES);
      expect(spy).toHaveBeenCalledTimes(JOB_MAX_BATCHES);
    });
  });

  describe('skipping what is held', () => {
    it('does not wait for a view somebody holds, takes the others, and takes it on the next run', async () => {
      const held = await viewed({ status: 'EXPIRED', expiresAt: future(), endReason: 'AUTHOR' });
      const free = await viewed({ status: 'EXPIRED', expiresAt: future(), endReason: 'AUTHOR' });
      const holder = await h.holdView(held.flash.id, held.viewer.id);
      const run = life.expireFlashes();
      expect(await h.doneOrBlocked(run)).toBe('done');
      expect((await run).views).toBe(1);
      expect([await views(held.flash.id), await views(free.flash.id)]).toEqual([1, 0]);
      holder.release();
      await holder.finished;
      expect((await life.expireFlashes()).views).toBe(1);
      expect(await views(held.flash.id)).toBe(0);
    });
  });

  describe('never throwing', () => {
    it('logs a failing batch, goes on and runs again afterwards', async () => {
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { flash } = await viewed({
        status: 'EXPIRED',
        expiresAt: future(),
        endReason: 'AUTHOR',
      });
      const spy = vi
        .spyOn(repository, 'deleteEndedViews')
        .mockRejectedValueOnce(new Error('db down'));
      await expect(life.expireFlashes()).resolves.toBeDefined();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('views failed'));
      expect(await views(flash.id)).toBe(1);
      spy.mockRestore();
      expect((await life.expireFlashes()).views).toBe(1);
    });

    it('does not let the phases before it stop it, nor it stop them', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const ended = await viewed({ status: 'EXPIRED', expiresAt: future(), endReason: 'AUTHOR' });
      const due = await viewed({ status: 'LIVE', expiresAt: past() });
      vi.spyOn(repository, 'dueEnds').mockRejectedValue(new Error('first phase down'));
      vi.spyOn(repository, 'lostStanding').mockRejectedValue(new Error('second phase down'));
      vi.spyOn(repository, 'filesDue').mockRejectedValue(new Error('third phase down'));
      const counts = await life.expireFlashes();
      // The views phase ran, and the Flash past its time (still LIVE: its phase failed) lost its views too.
      expect(counts.views).toBe(2);
      expect([await views(ended.flash.id), await views(due.flash.id)]).toEqual([0, 0]);
    });

    it('lets the ending of the Flashes happen although the views phase fails', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const due = await viewed({ status: 'LIVE', expiresAt: past() });
      vi.spyOn(repository, 'deleteEndedViews').mockRejectedValue(new Error('views phase down'));
      await life.expireFlashes();
      expect((await h.reload(due.flash.id))?.status).toBe('EXPIRED');
    });
  });
});
