import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { publishingProblem } from './swipe-flash.service.js';
import { LIVE_PUBLISHING, liveVisibility } from './swipe-live.rules.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import {
  formatCursor,
  SCHEDULE_BATCH,
  SCHEDULE_BATCH_MAX,
  SCHEDULE_MINE_PAGE,
  SCHEDULE_OVERDUE_MS,
  SCHEDULE_PAGE,
  startsAtInRange,
  type ScheduleCursor,
} from './swipe-live-schedule.rules.js';
import {
  SwipeLiveScheduleRepository,
  type ScheduleCandidate,
  type ScheduleHost,
  type ScheduleRow,
} from './swipe-live-schedule.repository.js';
import { SwipeLiveStartService } from './swipe-live-start.service.js';
import type { CreateScheduleInput, UpdateScheduleInput } from './swipe-live-schedule.schemas.js';

export interface ScheduleCard {
  id: string;
  title: string;
  startsAt: string;
}

export interface SchedulePage {
  items: ScheduleCard[];
  next: string | null;
}

export interface ScheduleListCard extends ScheduleCard {
  host: ScheduleHost;
  reminded: boolean;
}

export interface ScheduleListPage {
  items: ScheduleListCard[];
  next: string | null;
}

export interface AdminScheduleView extends ScheduleCard {
  host: { id: string; nickname: string; email: string };
}

const SWEEP_EVERY_MS = 60_000;

const notFound = () => new NotFoundException('Scheduled Live not found');

const toCard = (row: ScheduleRow): ScheduleCard => ({
  id: row.id,
  title: row.title,
  startsAt: row.startsAt.toISOString(),
});

const cursorOf = (row: ScheduleRow): string => formatCursor({ startsAt: row.startsAt, id: row.id });

/**
 * The cards of the Lives to come. No limit on how many a host schedules or how many reminders a
 * person asks for; the rate of the routes is the brake against scripts. A title is user text: it
 * never reaches a log or an error.
 */
@Injectable()
export class SwipeLiveScheduleService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveScheduleService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly repository: SwipeLiveScheduleRepository,
    private readonly live: SwipeLiveRepository,
    private readonly flash: SwipeFlashRepository,
    private readonly config: AppConfigService,
    private readonly activity: ActivityService,
    private readonly starts: SwipeLiveStartService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * The cards nobody started an hour after their time and the linked ones whose Live is no longer on
   * air (a round that was cut) are deleted, reminders with them; nobody is told.
   */
  async sweep(now = new Date()): Promise<void> {
    try {
      await this.repository.sweep(new Date(now.getTime() - SCHEDULE_OVERDUE_MS));
    } catch (error) {
      this.logger.error(`The schedules were not swept: ${String(error)}`);
    }
    // The clean-up at boot is tried again until it has worked once (it never throws).
    await this.starts.retryCleanup();
  }

  private floor(now: Date): Date {
    return new Date(now.getTime() - SCHEDULE_OVERDUE_MS);
  }

  private async allowed(userId: string, now: Date): Promise<void> {
    assertAllowedProfile(await this.repository.findProfile(userId), now);
  }

  /** The start's gate (standing, nickname, no open MINOR report) and the title's contact check. */
  private async mayPublish(userId: string, title: string | undefined, now: Date): Promise<void> {
    const problem = publishingProblem(
      await this.flash.authorState(userId, now),
      now,
      LIVE_PUBLISHING,
    );
    if (problem) throw problem;
    if (title !== undefined && title !== '' && sharesContact(title)) {
      throw new BadRequestException({
        errors: [
          { path: 'title', message: 'Do not include contact details or links in the title' },
        ],
      });
    }
  }

  private assertInRange(startsAt: Date, now: Date): void {
    if (!startsAtInRange(startsAt, now)) {
      throw new BadRequestException({
        errors: [
          {
            path: 'startsAt',
            message: 'The time must be from 5 minutes to 1 year from now',
          },
        ],
      });
    }
  }

  async create(
    user: AuthUser,
    input: CreateScheduleInput,
    now = new Date(),
  ): Promise<ScheduleCard> {
    await this.mayPublish(user.id, input.title, now);
    this.assertInRange(input.startsAt, now);
    const row = await this.repository.create(user.id, input.title, input.startsAt);
    if (!row) throw notFound();
    return toCard(row);
  }

  /** The host's own upcoming cards, soonest first. */
  async mine(
    user: AuthUser,
    after: ScheduleCursor | undefined,
    now = new Date(),
  ): Promise<SchedulePage> {
    await this.allowed(user.id, now);
    const rows = await this.repository.mine(
      user.id,
      after,
      this.floor(now),
      SCHEDULE_MINE_PAGE + 1,
    );
    const items = rows.slice(0, SCHEDULE_MINE_PAGE);
    const last = items[items.length - 1];
    return {
      items: items.map(toCard),
      next: rows.length > SCHEDULE_MINE_PAGE && last ? cursorOf(last) : null,
    };
  }

  /** Changes the title and the time of the host's own upcoming card; the reminders stay. */
  async update(
    user: AuthUser,
    id: string,
    input: UpdateScheduleInput,
    now = new Date(),
  ): Promise<ScheduleCard> {
    await this.mayPublish(user.id, input.title, now);
    if (input.startsAt) this.assertInRange(input.startsAt, now);
    const row = await this.repository.update(id, user.id, {
      title: input.title,
      startsAt: input.startsAt,
    });
    if (!row) throw notFound();
    return toCard(row);
  }

  /** 204 whatever was there: a card that is gone, not theirs or already linked deletes nothing. */
  async remove(user: AuthUser, id: string): Promise<void> {
    await this.repository.removeOwn(id, user.id);
  }

  /**
   * The cards the caller may see, one per host, soonest first. The next card of each host is read
   * first and the cursor applied after, in batches, until a page of visible ones is full; a batch of
   * cards that are not for the caller costs one read of standing and one of blocks, never one per
   * card. When the batches run out before the page is full the answer is what there is, with a cursor
   * that goes on from the last card read and never `null` while cards are left.
   */
  async list(
    user: AuthUser,
    after: ScheduleCursor | undefined,
    now = new Date(),
  ): Promise<ScheduleListPage> {
    await this.allowed(user.id, now);
    const floor = this.floor(now);
    const visible: ScheduleCandidate[] = [];
    let cursor = after;
    let exhausted = false;
    let lastRead: ScheduleCandidate | null = null;

    for (let batch = 0; batch < SCHEDULE_BATCH_MAX && visible.length <= SCHEDULE_PAGE; batch++) {
      const rows = await this.repository.nextPerHost(user.id, cursor, floor, SCHEDULE_BATCH);
      if (rows.length === 0) {
        exhausted = true;
        break;
      }
      const hostIds = rows.map((row) => row.hostId);
      const [allowedHosts, blocked] = await Promise.all([
        this.live.allowedHosts(hostIds, now),
        this.live.blockedAmong(user.id, hostIds),
      ]);
      for (const row of rows) {
        // The very rule of a Live for the deck: the host in standing and no block either way.
        const { visible: may } = liveVisibility(
          user.id,
          { hostId: row.hostId, audience: 'DECK' },
          {
            hostAllowed: allowedHosts.has(row.hostId),
            blocked: blocked.has(row.hostId),
            matched: false,
          },
        );
        if (may) visible.push(row);
      }
      lastRead = rows[rows.length - 1]!;
      cursor = { startsAt: lastRead.startsAt, id: lastRead.id };
      if (rows.length < SCHEDULE_BATCH) {
        exhausted = true;
        break;
      }
    }

    const full = visible.length > SCHEDULE_PAGE;
    const items = visible.slice(0, SCHEDULE_PAGE);
    const last = items[items.length - 1];
    // Page full: go on after the last card shown. Stopped early: after the last card read.
    let next: string | null = null;
    if (full && last) next = cursorOf(last);
    else if (!exhausted && lastRead) next = cursorOf(lastRead);

    const [hosts, reminded] = await Promise.all([
      this.repository.hostCards(items.map((row) => row.hostId)),
      this.repository.remindedAmong(
        user.id,
        items.map((row) => row.id),
      ),
    ]);
    return {
      items: items.flatMap((row) => {
        const host = hosts.get(row.hostId);
        // A host whose account went between the reads is not there any more.
        return host ? [{ ...toCard(row), host, reminded: reminded.has(row.id) }] : [];
      }),
      next,
    };
  }

  /** Whether `userId` may see the card of this host now: the rule of the list, for one card. */
  private async mayFollow(userId: string, hostId: string, now: Date): Promise<boolean> {
    if (hostId === userId) return false;
    const [allowedHosts, blocked] = await Promise.all([
      this.live.allowedHosts([hostId], now),
      this.live.blockedAmong(userId, [hostId]),
    ]);
    return liveVisibility(
      userId,
      { hostId, audience: 'DECK' },
      { hostAllowed: allowedHosts.has(hostId), blocked: blocked.has(hostId), matched: false },
    ).visible;
  }

  /** "Remind me": 404 for a card the caller may not see, their own, a linked one or one that is gone. */
  async remind(user: AuthUser, id: string, now = new Date()): Promise<void> {
    await this.allowed(user.id, now);
    const floor = this.floor(now);
    const hostId = await this.repository.upcomingHost(id, floor);
    if (!hostId || !(await this.mayFollow(user.id, hostId, now))) throw notFound();
    if (!(await this.repository.addReminder(id, user.id, floor))) throw notFound();
  }

  /** Takes the reminder back: 204 also when there was none or the card is gone. */
  async unremind(user: AuthUser, id: string): Promise<void> {
    await this.repository.removeReminder(id, user.id);
  }

  // ---- The team ----------------------------------------------------------------------------------

  async adminList(
    after: ScheduleCursor | undefined,
    now = new Date(),
  ): Promise<{ items: AdminScheduleView[]; next: string | null }> {
    const rows = await this.repository.adminList(this.floor(now), after, SCHEDULE_MINE_PAGE + 1);
    const shown = rows.slice(0, SCHEDULE_MINE_PAGE);
    const last = shown[shown.length - 1];
    return {
      next: rows.length > SCHEDULE_MINE_PAGE && last ? cursorOf(last) : null,
      items: shown.map((row) => ({
        id: row.id,
        title: row.title,
        startsAt: row.startsAt.toISOString(),
        host: {
          id: row.host.id,
          nickname: row.host.swipeProfile?.nickname ?? '—',
          email: row.host.email,
        },
      })),
    };
  }

  async adminRemove(actor: AuthUser, id: string): Promise<void> {
    const removed = await this.repository.adminRemove(id);
    if (!removed) throw notFound();
    await this.activity.record(actor, {
      action: 'swipe.live_schedule_removed',
      targetId: removed.id,
      targetLabel: removed.id,
      details: { hostId: removed.hostId },
    });
  }
}
