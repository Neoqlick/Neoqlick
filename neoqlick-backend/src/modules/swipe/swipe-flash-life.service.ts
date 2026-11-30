import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import {
  SwipeFlashLifeRepository,
  type FlashStep,
  type Settled,
} from './swipe-flash-life.repository.js';
import {
  CIRCLES_MAX,
  FLASH_ORPHAN_MIN_AGE_MS,
  flashStatusNow,
  flashViews,
  JOB_BATCH,
  JOB_MAX_BATCHES,
  MINE_MAX,
  ORPHAN_MAX_PER_RUN,
  type FlashStatus,
} from './swipe-flash.rules.js';
import { birthYearsFor } from './swipe.service.js';
import { SwipeRepository } from './swipe.repository.js';
import { FlashStorage } from './swipe.storage.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** `expireFlashes`, `flashCatchUp` and `socialCleanup`: first run after the start, then every ... */
const EXPIRE_FIRST_MS = MINUTE_MS;
const EXPIRE_EVERY_MS = 5 * MINUTE_MS;
const CATCH_UP_FIRST_MS = 5 * MINUTE_MS;
const CATCH_UP_EVERY_MS = HOUR_MS;
const CLEANUP_FIRST_MS = 10 * MINUTE_MS;
const CLEANUP_EVERY_MS = 12 * HOUR_MS;

/** A circle: someone's Flash the viewer may open. Never the file. */
export interface CircleView {
  id: string;
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  once: boolean;
  /** Always false until opening exists (B3). */
  seen: boolean;
}

/** One of the author's own Flashes in `GET /swipe/flashes/mine`. */
export interface MineView {
  id: string;
  ref: string;
  status: FlashStatus;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  expiresAt: string;
  /** Null while it lives and under 3 opens (6.2.1.1 rule 8). */
  views: number | null;
  /** Null while it lives and under 3 opens; nobody can react before B3, so an empty list after. */
  reactions: { kind: string; nickname: string }[] | null;
}

export interface JobCounts {
  [name: string]: number;
}

/**
 * What happens to a Flash after it is published (architecture 6.2.1.2, 6.2.1.5, 6.2.1.6): the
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

  constructor(
    private readonly repository: SwipeFlashLifeRepository,
    private readonly swipe: SwipeRepository,
    private readonly storage: FlashStorage,
    private readonly config: AppConfigService,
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
  async circles(userId: string, now = new Date()): Promise<{ items: CircleView[] }> {
    const profile = assertAllowedProfile(await this.swipe.findProfile(userId), now);
    const found = await this.repository.circles(
      {
        id: userId,
        seeking: profile.seeking,
        birthYears: birthYearsFor(profile.ageMin, profile.ageMax, now),
        country: profile.sameCountry && profile.country ? profile.country : undefined,
      },
      now,
      CIRCLES_MAX,
    );
    return {
      items: found.map(({ fromMatch, row }) => ({
        id: row.id,
        nickname: row.nickname,
        verified: row.verified,
        fromMatch,
        once: row.viewMode === 'ONCE',
        seen: false,
      })),
    };
  }

  /** The author's own Flashes, with the results that the rules allow (`GET /swipe/flashes/mine`). */
  async mine(userId: string, now = new Date()): Promise<{ items: MineView[] }> {
    const rows = await this.repository.mine(userId, MINE_MAX);
    return {
      items: rows.map((row) => {
        const views = flashViews(row, now);
        return {
          id: row.id,
          ref: row.ref,
          status: flashStatusNow(row, now),
          viewMode: row.viewMode,
          audience: row.audience,
          expiresAt: row.expiresAt.toISOString(),
          views,
          reactions: views === null ? null : [],
        };
      }),
    };
  }

  // ---- The author's delete -----------------------------------------------------------------------

  /**
   * The author ends a Flash in any state (`DELETE /swipe/flashes/:id`, never off): 404 for one that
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
    if (!settled.removeKey) return false;
    try {
      await this.storage.remove(settled.removeKey);
      return true;
    } catch (error) {
      this.logger.error(`Could not remove ${settled.removeKey}: ${String(error)}`);
      return false;
    }
  }

  /**
   * Settles every Flash `find` gives, in batches, each in its own transaction. A row that fails is
   * logged and left (and not asked for again in this run); the rest go on.
   */
  private async drain(
    find: (take: number, exclude: string[]) => Promise<string[]>,
    step: FlashStep,
    at: Date | undefined,
    counts: JobCounts,
    key: string,
  ): Promise<void> {
    const seen: string[] = [];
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
        }
      }
      if (ids.length < JOB_BATCH) return;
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
   * stopped job only leaves files on disk.
   */
  expireFlashes(at?: Date): Promise<JobCounts> {
    return this.job('expireFlashes', async (counts) => {
      const now = () => at ?? new Date();
      await this.drain(
        (take, exclude) => this.repository.dueEnds(now(), take, exclude),
        { kind: 'END', trigger: 'TIME' },
        at,
        counts,
        'ended',
      );
      await this.drain(
        (take, exclude) => this.repository.lostStanding(now(), take, exclude),
        { kind: 'LOST_STANDING' },
        at,
        counts,
        'standing',
      );
      await this.drain(
        (take, exclude) => this.repository.filesDue(now(), take, exclude),
        { kind: 'FILE' },
        at,
        counts,
        'cleared',
      );
    });
  }

  /**
   * Hourly: releases `HELD` Flashes at the end of their term, gives a term to those with none,
   * deletes the files that are due, and deletes the files in `flash/` that no row points to.
   */
  flashCatchUp(at?: Date): Promise<JobCounts> {
    return this.job('flashCatchUp', async (counts) => {
      const now = () => at ?? new Date();
      await this.drain(
        (take, exclude) => this.repository.heldDue(now(), take, exclude),
        { kind: 'RELEASE' },
        at,
        counts,
        'released',
      );
      await this.drain(
        (take, exclude) => this.repository.heldWithoutTerm(take, exclude),
        { kind: 'TERM' },
        at,
        counts,
        'termed',
      );
      await this.drain(
        (take, exclude) => this.repository.filesDue(now(), take, exclude),
        { kind: 'FILE' },
        at,
        counts,
        'cleared',
      );
      counts.orphans = await this.sweepOrphans(now());
    });
  }

  /**
   * Deletes files in `flash/` that no Flash row points to and that are older than an hour (a file
   * being published is younger: it is written just before its row; a file whose row was deleted
   * with the account, or whose removal failed after the key was cleared, is older). Bounded per
   * run; a file that is a key of a row is never touched.
   */
  async sweepOrphans(now: Date): Promise<number> {
    const old = (await this.storage.list())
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

  /** Twice a day: deletes the rows of Flashes that ended 30 days ago and have nothing left to keep. */
  socialCleanup(at?: Date): Promise<JobCounts> {
    return this.job('socialCleanup', async (counts) => {
      await this.drain(
        (take, exclude) => this.repository.rowsDue(at ?? new Date(), take, exclude),
        { kind: 'ROW' },
        at,
        counts,
        'rows',
      );
    });
  }
}
