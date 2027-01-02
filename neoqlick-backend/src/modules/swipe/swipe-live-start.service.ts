import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { liveVisibility } from './swipe-live.rules.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveScheduleRepository } from './swipe-live-schedule.repository.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import { SwipePushService } from './swipe-push.service.js';

/**
 * Matches read and told per round. It protects the machine (the database and the push service),
 * not the product: every match who may be told is, however many rounds that takes.
 */
export const LIVE_START_BATCH = 200;
/** Entries written at once inside a round: few, so other requests keep their database connections. */
export const LIVE_START_PARALLEL = 3;

/**
 * Tells people that a Live is on air: the ones who asked to be reminded of its schedule get one
 * `LIVE_REMINDER`, and the host's matches who did not ask get one `LIVE_STARTED`, so nobody gets
 * both and nobody is left out. One entry in the centre and, within the push service's rules, one push
 * per person per Live. It runs in the background after the host's track first goes on air (never
 * inside the start or the webhook's request), and a failure is logged and never reaches the Live. The
 * claim of `startNotifiedAt` (which also links the schedule) is the only way in, so a repeated
 * webhook, a return of the host and a second process send nothing; the rest of a round interrupted by
 * a restart is not sent later (a late alert for a Live is worse than none), and the schedule it had
 * linked is deleted when the API starts.
 */
@Injectable()
export class SwipeLiveStartService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SwipeLiveStartService.name);
  /** The clean-up of what a restart cut, made once and before any round of this process. */
  private booted: Promise<void> | null = null;
  /** When this process started: a Live claimed before it belongs to a round that is dead. */
  private readonly bootAt = new Date();
  /** Whether the clean-up of the cut rounds has worked once. */
  private cleaned = false;

  constructor(
    sfu: SwipeLiveSfuService,
    private readonly repository: SwipeLiveRepository,
    private readonly schedules: SwipeLiveScheduleRepository,
    private readonly push: SwipePushService,
  ) {
    sfu.registerOnAir((streamId, now) => this.onAir(streamId, now));
  }

  onApplicationBootstrap(): void {
    void this.boot();
  }

  /**
   * No round outlives a restart: the schedules a dead round had linked are deleted, once, before the
   * first round of this process claims (a boot's reconcile may announce a Live at once).
   */
  boot(): Promise<void> {
    this.booted ??= this.cleanCut();
    return this.booted;
  }

  /**
   * Deletes the schedules linked by a Live claimed before this process started. A round of this
   * process claims after `bootAt`, so it is never touched, whenever this runs.
   */
  private async cleanCut(): Promise<void> {
    try {
      await this.schedules.deleteLinkedBefore(this.bootAt);
      this.cleaned = true;
    } catch (error) {
      this.logger.error(`The schedules of a cut round were not deleted: ${String(error)}`);
    }
  }

  /** The minute sweep tries the boot's clean-up again until it has worked once. */
  async retryCleanup(): Promise<void> {
    await this.boot();
    if (!this.cleaned) await this.cleanCut();
  }

  /** The host's track is on air: claim the announcement and, only if won, tell the people. */
  async onAir(streamId: string, now = new Date()): Promise<void> {
    let scheduleId: string | null = null;
    try {
      await this.boot();
      const claimed = await this.repository.claimStartNotified(streamId, now);
      if (!claimed) return;
      scheduleId = claimed.scheduleId;
      if (scheduleId) {
        // Their round failing leaves the matches their notice; the ones who asked stay out of it.
        try {
          await this.tellReminded(streamId, claimed.hostId, scheduleId, now);
        } catch (error) {
          this.logger.warn(`The reminders of Live ${streamId} were not all told: ${String(error)}`);
        }
      }
      await this.tellMatches(streamId, claimed.hostId, scheduleId, now);
    } catch (error) {
      this.logger.error(`The start of Live ${streamId} was not announced: ${String(error)}`);
    } finally {
      // However the round ended, the schedule it announced is finished: no row outlives its Live.
      if (scheduleId) {
        await this.schedules.deleteLinked(scheduleId).catch((error: unknown) => {
          this.logger.error(`A finished schedule was not deleted: ${String(error)}`);
        });
      }
    }
  }

  /** Whoever of these people may be told: in standing, no block, and the Live's audience as it is now. */
  private async recipientsOf(
    ids: string[],
    hostId: string,
    live: { hostId: string; audience: 'DECK' | 'MATCHES' },
    now: Date,
  ): Promise<string[]> {
    const [entered, blocked, matched] = await Promise.all([
      this.repository.allowedViewers(ids, now),
      this.repository.blockedAmong(hostId, ids),
      live.audience === 'MATCHES' ? this.repository.matchedAmong(hostId, ids) : new Set<string>(),
    ]);
    return ids.filter(
      (id) =>
        entered.has(id) &&
        liveVisibility(id, live, {
          hostAllowed: true,
          blocked: blocked.has(id),
          matched: matched.has(id),
        }).visible,
    );
  }

  private async send(
    recipients: string[],
    hostId: string,
    kind: 'LIVE_STARTED' | 'LIVE_REMINDER',
    streamId: string,
    now: Date,
  ): Promise<void> {
    for (let from = 0; from < recipients.length; from += LIVE_START_PARALLEL) {
      // The centre re-reads the block and the push checks standing, switches and the limit.
      await Promise.all(
        recipients
          .slice(from, from + LIVE_START_PARALLEL)
          .map((userId) =>
            this.push
              .notify(userId, hostId, kind, { liveId: streamId }, { now })
              .catch((error) => this.logger.error(`A Live's start was not told: ${String(error)}`)),
          ),
      );
    }
  }

  /**
   * The people who asked to be reminded, in rounds, each read again: the Live (still on air, its host
   * in standing), the people's standing and blocks, and the audience as it is now (a match that ended
   * after the reminder is told for a DECK Live and not for a MATCHES one).
   */
  private async tellReminded(
    streamId: string,
    hostId: string,
    scheduleId: string,
    now: Date,
  ): Promise<void> {
    let after: string | null = null;
    for (;;) {
      const live = await this.repository.stillOnAir(streamId, now);
      if (!live) return;
      const page = await this.schedules.remindersPage(scheduleId, after, LIVE_START_BATCH);
      if (page.length === 0) return;
      after = page[page.length - 1]!;
      await this.send(
        await this.recipientsOf(page, hostId, live, now),
        hostId,
        'LIVE_REMINDER',
        streamId,
        now,
      );
      if (page.length < LIVE_START_BATCH) return;
    }
  }

  /** Rounds of the host's matches, each read again, until the matches or the Live are over. */
  private async tellMatches(
    streamId: string,
    hostId: string,
    scheduleId: string | null,
    now: Date,
  ): Promise<void> {
    let after: string | null = null;
    for (;;) {
      // The Live is read before every round: once it ended, or its host is out of standing, the
      // rest get nothing.
      const live = await this.repository.stillOnAir(streamId, now);
      if (!live) return;
      const page = await this.repository.matchesPage(hostId, after, LIVE_START_BATCH);
      if (page.length === 0) return;
      after = page[page.length - 1]!.id;

      // The people are read for this round, so a match ended or a block made meanwhile is seen. The
      // ones who asked to be reminded were told by their own round: nobody gets both.
      const partnerIds = page.map((match) => match.partnerId);
      const reminded = scheduleId
        ? await this.schedules.remindersAmong(scheduleId, partnerIds)
        : new Set<string>();
      const recipients = await this.recipientsOf(
        partnerIds.filter((partnerId) => !reminded.has(partnerId)),
        hostId,
        // They are the host's matches as they were read for this round: the Live is visible to them
        // whatever its audience (the DECK stand-in only says so; no match is read twice).
        { hostId, audience: 'DECK' },
        now,
      );
      await this.send(recipients, hostId, 'LIVE_STARTED', streamId, now);
      if (page.length < LIVE_START_BATCH) return;
    }
  }
}
