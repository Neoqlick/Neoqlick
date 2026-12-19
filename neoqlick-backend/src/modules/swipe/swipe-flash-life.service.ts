import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Paginated } from '../../common/types/paginated.js';
import { paginate, pageToSkipTake } from '../../common/types/paginated.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import {
  SwipeFlashLifeRepository,
  type FlashStep,
  type Settled,
  type TrayPersonRow,
} from './swipe-flash-life.repository.js';
import {
  ageHours,
  FLASH_ORPHAN_MIN_AGE_MS,
  authorSees,
  authorStatus,
  FAILED_ROW_ASIDE_MS,
  JOB_BATCH,
  JOB_MAX_BATCHES,
  MINE_MAX,
  ORPHAN_MAX_PER_RUN,
  TRAY_FLASHES_MAX,
  TRAY_PEOPLE_MAX,
} from './swipe-flash.rules.js';
import type { MyFlashView } from './swipe-flash.service.js';
import { placeView, type PlaceView } from './swipe-places.view.js';
import type { StickerView } from './swipe-flash-stickers.view.js';
import { circleViewerOf } from './swipe-flash.viewable.js';
import { isUuid, type ReactionKind } from './swipe-flash-view.rules.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeFlashModService } from './swipe-flash-mod.service.js';
import { SwipeHeldCasesService } from './swipe-held-cases.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { FlashStorage } from './swipe.storage.js';

/** The time a job works at: the clock of a test, or the real one read when it is asked. */
const clock = (at: Date | undefined): Date => at ?? new Date();

const MINUTE_MS = 60_000;
/** The views of what ended are deleted in passes of a batch: a busy hour leaves many more rows than Flashes. */
export const VIEW_MAX_BATCHES = 50;
const HOUR_MS = 60 * MINUTE_MS;

/** `expireFlashes`, `flashCatchUp` and `socialCleanup`: first run after the start, then every ... */
const EXPIRE_FIRST_MS = MINUTE_MS;
const EXPIRE_EVERY_MS = 5 * MINUTE_MS;
const CATCH_UP_FIRST_MS = 5 * MINUTE_MS;
const CATCH_UP_EVERY_MS = HOUR_MS;
const CLEANUP_FIRST_MS = 10 * MINUTE_MS;
const CLEANUP_EVERY_MS = 12 * HOUR_MS;

/** A person of the tray: no id of theirs, no file, no time of a view; the Flashes oldest first. */
export interface TrayPerson {
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  photoId: string | null;
  /** How many of the listed Flashes the caller has not been served. */
  unseen: number;
  /** Whole hours since the newest Flash. */
  ageHours: number;
  flashes: { id: string; once: boolean; seen: boolean; ageHours: number }[];
}

/** The people of a tray as the API says them (the place page lists its circles the same way). */
export function trayPeople(tray: TrayPersonRow[], now: Date): TrayPerson[] {
  return tray.map((person) => ({
    nickname: person.nickname,
    verified: person.verified,
    fromMatch: person.fromMatch,
    photoId: person.photoId,
    unseen: person.flashes.filter((flash) => !flash.seen).length,
    ageHours: ageHours(person.flashes[person.flashes.length - 1]!.createdAt, now),
    flashes: person.flashes.map((flash) => ({
      id: flash.id,
      once: flash.viewMode === 'ONCE',
      seen: flash.seen,
      ageHours: ageHours(flash.createdAt, now),
    })),
  }));
}

/** The caller's own circle: their first public photo, their name and their live Flashes in time. */
export interface TrayMine {
  photoId: string | null;
  nickname: string | null;
  live: number;
}

/**
 * One of the author's own Flashes in `GET /swipe/flashes/mine`: the shape publishing answers, and
 * how many people are in its list (null unless it is `LIVE`, in time and its author in standing:
 * after that nothing is left to count).
 */
export type MineView = MyFlashView & {
  views: number | null;
  place: PlaceView | null;
  stickers: StickerView[];
  altText: string | null;
};

/** A person in the author's list: the name they opened the Flash with, their photo and their reaction. */
export interface ViewerView {
  ref: string;
  nickname: string;
  /** The person's first LIVE public photo (loaded through the checked photo route), or null. */
  photoId: string | null;
  reaction: ReactionKind | null;
}

export interface JobCounts {
  [name: string]: number;
}

/**
 * What happens to a Flash after it is published: the
 * circles, the author's list and delete, and the three jobs. Every job catches its own errors,
 * never throws, and a row that fails does not stop the others. Two API instances running one at
 * once are safe: each Flash is settled in a transaction that takes its lock and reads it again,
 * and a row another worker holds is skipped.
 */
@Injectable()
export class SwipeFlashLifeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SwipeFlashLifeService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = new Set<string>();
  /** Flashes whose settling failed: left alone until the time, so they never starve the rest. */
  private asideUntil = new Map<string, number>();

  constructor(
    private readonly repository: SwipeFlashLifeRepository,
    private readonly swipe: SwipeRepository,
    private readonly storage: FlashStorage,
    private readonly config: AppConfigService,
    @Optional() private readonly flashMod?: SwipeFlashModService,
    @Optional() private readonly metrics?: SwipeSocialMetricsService,
    @Optional() private readonly heldCases?: SwipeHeldCasesService,
  ) {}

  // ---- Timers ------------------------------------------------------------------------------------

  onApplicationBootstrap(): void {
    if (this.config.nodeEnv === 'test') return;
    const every = (first: number, period: number, job: () => Promise<unknown>) => {
      const run = () => void job();
      this.timers.push(setTimeout(run, first).unref(), setInterval(run, period).unref());
    };
    every(EXPIRE_FIRST_MS, EXPIRE_EVERY_MS, () => this.expireFlashes());
    every(CATCH_UP_FIRST_MS, CATCH_UP_EVERY_MS, () => this.flashCatchUp());
    every(CLEANUP_FIRST_MS, CLEANUP_EVERY_MS, () => this.socialCleanup());
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  // ---- Reads -------------------------------------------------------------------------------------

  /**
   * The circles (`GET /swipe/flashes`): at most 30, matches first, never the file. What is shown is
   * read now: a Flash past its time, an owner who lost standing, a block or a suspension makes it
   * disappear on this very read, with no job involved.
   */
  async circles(
    userId: string,
    now = new Date(),
  ): Promise<{ people: TrayPerson[]; mine: TrayMine }> {
    const profile = assertAllowedProfile(await this.swipe.findProfile(userId), now);
    // The viewer's own standing: an inactive account or a shared suspension (the deck's gate misses it).
    if (!(await this.repository.viewerAllowed(userId, now))) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    const viewer = circleViewerOf(userId, profile, now);
    // One snapshot: people and mine are read together and never disagree.
    const { tray, own } = await this.repository.screen(
      viewer,
      now,
      TRAY_PEOPLE_MAX,
      TRAY_FLASHES_MAX,
    );
    return {
      people: trayPeople(tray, now),
      mine: { photoId: own.photoId, nickname: profile.nickname, live: own.live },
    };
  }

  /**
   * The author's own Flashes (`GET /swipe/flashes/mine`), with the status the author is told
   * (`authorStatus`) and without the ones no longer listed (`authorSees`). `views` is the length of
   * the list of each (`GET /swipe/flashes/:id/viewers`) while there is one, null otherwise.
   */
  async mine(userId: string, now = new Date()): Promise<{ items: MineView[] }> {
    const rows = await this.repository.mine(userId, MINE_MAX, now);
    const standing = rows.some((row) => row.status === 'LIVE' && row.expiresAt > now)
      ? await this.repository.authorInStanding(userId, now)
      : false;
    return {
      items: rows
        .filter((row) => authorSees(row, now))
        .map((row) => ({
          id: row.id,
          ref: row.ref,
          status: authorStatus(row, now),
          viewMode: row.viewMode,
          audience: row.audience,
          expiresAt: row.expiresAt.toISOString(),
          views: standing && row.status === 'LIVE' && row.expiresAt > now ? row._count.views : null,
          place: placeView(row),
          stickers: row.stickerViews,
          altText: row.altText,
        })),
    };
  }

  /**
   * `GET /swipe/flashes/:id/viewers`: who opened the author's own Flash, live and by name, a page
   * of it. The one 404 for everything that is not their own `LIVE` Flash in time with its author in
   * good standing: a hidden, held, ended or foreign one, an id that is not one.
   */
  async viewers(
    userId: string,
    id: string,
    page: number,
    pageSize: number,
    now = new Date(),
  ): Promise<Paginated<ViewerView>> {
    if (!isUuid(id)) throw new NotFoundException();
    const { skip, take } = pageToSkipTake(page, pageSize);
    const found = await this.repository.viewersOf(userId, id, now, skip, take);
    if (!found) throw new NotFoundException();
    return paginate(found.items, found.total, page, pageSize);
  }

  // ---- The author's delete -----------------------------------------------------------------------

  /**
   * The author ends a Flash in any state (`DELETE /swipe/flashes/:id`): 404 for one that
   * is not theirs or does not exist. An ended one stays as it is (a `HELD` file cannot be made to
   * disappear by deleting); the file goes as soon as the rules allow, within this call.
   */
  async delete(userId: string, id: string, now?: Date): Promise<void> {
    const settled = await this.repository.settle(
      id,
      { kind: 'END', trigger: 'AUTHOR', authorId: userId },
      { at: now },
    );
    if (!settled.found) throw new NotFoundException();
    await this.removeFile(settled);
  }

  // ---- Jobs --------------------------------------------------------------------------------------

  /** Removes a file whose row no longer points to it; a failure is logged, the sweep deletes it later. */
  private async removeFile(settled: Settled): Promise<boolean> {
    // The covers' own files cleared with it: best effort, the orphan sweep deletes a stray.
    for (const key of settled.coverKeys) {
      await this.storage.remove(key).catch((error: unknown) => {
        this.logger.error(`Could not remove cover ${key}: ${String(error)}`);
      });
    }
    if (!settled.removeKey) return false;
    try {
      await this.storage.remove(settled.removeKey);
      return true;
    } catch (error) {
      this.logger.error(`Could not remove ${settled.removeKey}: ${String(error)}`);
      return false;
    }
  }

  /** The Flashes set aside after a failure, still within their hour; the others are forgotten. */
  private setAside(at: Date | undefined): string[] {
    const now = (at ?? new Date()).getTime();
    for (const [id, until] of this.asideUntil) if (until <= now) this.asideUntil.delete(id);
    return [...this.asideUntil.keys()];
  }

  /**
   * Settles every Flash `find` gives, in batches, each in its own transaction. A row that fails is
   * logged and set aside for an hour (in memory, on this instance), so a row that can never finish
   * does not take a slot of every run; the rest go on.
   */
  private async drain(
    find: (take: number, exclude: string[]) => Promise<string[]>,
    step: FlashStep,
    at: Date | undefined,
    counts: JobCounts,
    key: string,
  ): Promise<void> {
    const seen: string[] = [...this.setAside(at)];
    for (let batch = 0; batch < JOB_MAX_BATCHES; batch += 1) {
      const ids = await find(JOB_BATCH, seen);
      if (ids.length === 0) return;
      seen.push(...ids);
      for (const id of ids) {
        try {
          const settled = await this.repository.settle(id, step, { at, skipLocked: true });
          if (settled.changed) counts[key] = (counts[key] ?? 0) + 1;
          if (await this.removeFile(settled)) counts.files = (counts.files ?? 0) + 1;
        } catch (error) {
          counts.failed = (counts.failed ?? 0) + 1;
          this.logger.error(`Flash ${id} (${step.kind}): ${String(error)}`);
          this.asideUntil.set(id, (at ?? new Date()).getTime() + FAILED_ROW_ASIDE_MS);
        }
      }
      if (ids.length < JOB_BATCH) return;
    }
  }

  /** A phase of a job: its failure is logged and the next phase still runs. */
  private async phase(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`${name} failed: ${String(error)}`);
    }
  }

  /** One run of a job at a time on this instance; the others on the database's locks. */
  private async job(name: string, work: (counts: JobCounts) => Promise<void>): Promise<JobCounts> {
    const counts: JobCounts = {};
    if (this.running.has(name)) return counts;
    this.running.add(name);
    try {
      await work(counts);
    } catch (error) {
      this.logger.error(`${name} failed: ${String(error)}`);
    } finally {
      this.running.delete(name);
    }
    if (Object.keys(counts).length > 0) this.logger.log(`${name}: ${JSON.stringify(counts)}`);
    return counts;
  }

  /**
   * Every 5 minutes: ends the Flashes whose time has passed, ends those of people who lost
   * standing, and deletes the files that may go. Expiry is also enforced on every read, so a
   * stopped job only leaves files on disk. The three phases are independent: one that fails is
   * logged and the next still runs.
   */
  expireFlashes(at?: Date): Promise<JobCounts> {
    return this.job('expireFlashes', async (counts) => {
      await this.phase('ends', () =>
        this.drain(
          (take, exclude) => this.repository.dueEnds(clock(at), take, exclude),
          { kind: 'END', trigger: 'TIME' },
          at,
          counts,
          'ended',
        ),
      );
      await this.phase('standing', () =>
        this.drain(
          (take, exclude) => this.repository.lostStanding(clock(at), take, exclude),
          { kind: 'LOST_STANDING' },
          at,
          counts,
          'standing',
        ),
      );
      await this.phase('files', () =>
        this.drain(
          (take, exclude) => this.repository.filesDue(clock(at), take, exclude),
          { kind: 'FILE' },
          at,
          counts,
          'cleared',
        ),
      );
      await this.phase('views', () => this.deleteEndedViews(at, counts));
      await this.phase('reactions', () => this.deleteEndedReactions(at, counts));
      await this.phase('answers', () => this.deleteEndedAnswers(at, counts));
    });
  }

  /**
   * Deletes the views of Flashes that ended (nothing is left to show), in batches, each one
   * statement that skips the rows somebody holds. A failing batch is the phase's to log; it never
   * reaches the other phases.
   */
  private async deleteEndedViews(at: Date | undefined, counts: JobCounts): Promise<void> {
    for (let batch = 0; batch < VIEW_MAX_BATCHES; batch += 1) {
      const deleted = await this.repository.deleteEndedViews(clock(at), JOB_BATCH);
      if (deleted > 0) counts.views = (counts.views ?? 0) + deleted;
      if (deleted < JOB_BATCH) return;
    }
  }

  /** The same for their reactions: a phase of its own, so one failing never stops the other. */
  private async deleteEndedReactions(at: Date | undefined, counts: JobCounts): Promise<void> {
    for (let batch = 0; batch < VIEW_MAX_BATCHES; batch += 1) {
      const deleted = await this.repository.deleteEndedReactions(clock(at), JOB_BATCH);
      if (deleted > 0) counts.reactions = (counts.reactions ?? 0) + deleted;
      if (deleted < JOB_BATCH) return;
    }
  }

  /** And their answers (a tombstone too): nothing about who answered outlives the Flash's time. */
  private async deleteEndedAnswers(at: Date | undefined, counts: JobCounts): Promise<void> {
    for (let batch = 0; batch < VIEW_MAX_BATCHES; batch += 1) {
      const deleted = await this.repository.deleteEndedAnswers(clock(at), JOB_BATCH);
      if (deleted > 0) counts.answers = (counts.answers ?? 0) + deleted;
      if (deleted < JOB_BATCH) return;
    }
  }

  /**
   * Hourly: releases `HELD` Flashes at the end of their term, gives a term to those with none,
   * deletes the files that are due, and deletes the files in `flash/` that no row points to. Each
   * phase is independent of the others, and what it did is logged only when it did something.
   */
  flashCatchUp(at?: Date): Promise<JobCounts> {
    return this.job('flashCatchUp', async (counts) => {
      await this.phase('release', () =>
        this.drain(
          (take, exclude) => this.repository.heldDue(clock(at), take, exclude),
          { kind: 'RELEASE' },
          at,
          counts,
          'released',
        ),
      );
      await this.phase('term', () =>
        this.drain(
          (take, exclude) => this.repository.heldWithoutTerm(take, exclude),
          { kind: 'TERM' },
          at,
          counts,
          'termed',
        ),
      );
      await this.phase('files', () =>
        this.drain(
          (take, exclude) => this.repository.filesDue(clock(at), take, exclude),
          { kind: 'FILE' },
          at,
          counts,
          'cleared',
        ),
      );
      await this.phase('orphans', async () => {
        const removed = await this.sweepOrphans(clock(at));
        if (removed > 0) counts.orphans = removed;
      });
      if (this.flashMod) {
        const mod = this.flashMod;
        await this.phase('held90d', async () => {
          const res = await mod.expireOldHeldReports(clock(at));
          if (res.expiredReports > 0) counts.expiredReports = res.expiredReports;
          if (res.releasedFlashes > 0) counts.released90d = res.releasedFlashes;
        });
      }
      if (this.metrics) {
        const m = this.metrics;
        await this.phase('watchdog', async () => {
          if (await m.runWatchdog(clock(at))) counts.watchdog = 1;
        });
      }
    });
  }

  /**
   * Deletes files in `flash/` that no Flash row points to and that are older than an hour (a file
   * being published is younger: it is written just before its row; a file whose row was deleted
   * with the account, or whose removal failed after the key was cleared, is older). The oldest go
   * first, at most 1,000 a run; a file that is a key of a row is never touched. A folder that
   * cannot be read throws (only a missing one is empty), so the phase logs it.
   */
  async sweepOrphans(now: Date): Promise<number> {
    const old = (await this.storage.listStrict())
      .filter((file) => now.getTime() - file.modifiedAt.getTime() >= FLASH_ORPHAN_MIN_AGE_MS)
      .toSorted((a, b) => a.modifiedAt.getTime() - b.modifiedAt.getTime());
    let removed = 0;
    for (let from = 0; from < old.length && removed < ORPHAN_MAX_PER_RUN; from += JOB_BATCH) {
      const keys = old.slice(from, from + JOB_BATCH).map((file) => file.key);
      const used = await this.repository.referencedKeys(keys);
      for (const key of keys) {
        if (used.has(key) || removed >= ORPHAN_MAX_PER_RUN) continue;
        try {
          await this.storage.remove(key);
          removed += 1;
        } catch (error) {
          this.logger.error(`Could not remove stray ${key}: ${String(error)}`);
        }
      }
    }
    return removed;
  }

  /** Twice a day: deletes Flash rows, held cases past term, old counters/notices/appeals/reports/logs. */
  socialCleanup(at?: Date): Promise<JobCounts> {
    return this.job('socialCleanup', async (counts) => {
      await this.phase('rows', () =>
        this.drain(
          (take, exclude) => this.repository.rowsDue(at ?? new Date(), take, exclude),
          { kind: 'ROW' },
          at,
          counts,
          'rows',
        ),
      );
      if (this.heldCases) {
        const hc = this.heldCases;
        await this.phase('heldCases', async () => {
          const deleted = await hc.cleanupExpired(clock(at));
          if (deleted > 0) counts.heldCases = deleted;
        });
      }
      if (this.metrics) {
        const m = this.metrics;
        await this.phase('retention', async () => {
          const res = await m.cleanupRetention(clock(at));
          for (const [k, v] of Object.entries(res)) {
            if (v > 0) counts[k] = v;
          }
        });
      }
    });
  }
}
