import { Injectable, Logger } from '@nestjs/common';
import { liveVisibility } from './swipe-live.rules.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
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
 * Tells the host's matches that a Live is on air: one entry in the centre and, within the push
 * service's rules, one push per person per Live. It runs in the background after the host's track
 * first goes on air (never inside the start or the webhook's request), and a failure is logged and
 * never reaches the Live. The claim of `startNotifiedAt` is the only way in, so a repeated webhook,
 * a return of the host and a second process send nothing; the rest of a round interrupted by a
 * restart is not sent later (a late alert for a Live is worse than none).
 */
@Injectable()
export class SwipeLiveStartService {
  private readonly logger = new Logger(SwipeLiveStartService.name);

  constructor(
    sfu: SwipeLiveSfuService,
    private readonly repository: SwipeLiveRepository,
    private readonly push: SwipePushService,
  ) {
    sfu.registerOnAir((streamId, now) => this.onAir(streamId, now));
  }

  /** The host's track is on air: claim the announcement and, only if won, tell the matches. */
  async onAir(streamId: string, now = new Date()): Promise<void> {
    try {
      const claimed = await this.repository.claimStartNotified(streamId, now);
      if (!claimed) return;
      await this.tellMatches(streamId, claimed.hostId, now);
    } catch (error) {
      this.logger.error(`The start of Live ${streamId} was not announced: ${String(error)}`);
    }
  }

  /** Rounds of the host's matches, each read again, until the matches or the Live are over. */
  private async tellMatches(streamId: string, hostId: string, now: Date): Promise<void> {
    let after: string | null = null;
    for (;;) {
      // The Live is read before every round: once it ended, or its host is out of standing, the
      // rest get nothing.
      const live = await this.repository.stillOnAir(streamId, now);
      if (!live) return;
      const page = await this.repository.matchesPage(hostId, after, LIVE_START_BATCH);
      if (page.length === 0) return;
      after = page[page.length - 1]!.id;

      // The people are read for this round, so a match ended or a block made meanwhile is seen.
      const partnerIds = page.map((match) => match.partnerId);
      const [entered, blocked] = await Promise.all([
        this.repository.allowedViewers(partnerIds, now),
        this.repository.blockedAmong(hostId, partnerIds),
      ]);
      const recipients = partnerIds.filter(
        (partnerId) =>
          entered.has(partnerId) &&
          liveVisibility(partnerId, live, {
            hostAllowed: true,
            blocked: blocked.has(partnerId),
            matched: true,
          }).visible,
      );
      for (let from = 0; from < recipients.length; from += LIVE_START_PARALLEL) {
        // The centre re-reads the block and the push checks standing, switches and the limit.
        await Promise.all(
          recipients
            .slice(from, from + LIVE_START_PARALLEL)
            .map((userId) =>
              this.push
                .notify(userId, hostId, 'LIVE_STARTED', { liveId: streamId }, { now })
                .catch((error) =>
                  this.logger.error(`A Live's start was not told: ${String(error)}`),
                ),
            ),
        );
      }
      if (page.length < LIVE_START_BATCH) return;
    }
  }
}
