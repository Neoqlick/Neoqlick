import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { toApiLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type {
  Prisma,
  SwipeAvailability,
  SwipeReport,
  SwipeReportReason,
} from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import type { ProfileChanges, ProfileLock } from '../auth/profile-lock.js';
import { ProfileLocks } from '../auth/profile-lock.js';
import { MailService } from '../mail/mail.service.js';
import { assertAllowedProfile, isSuspended } from './swipe-allowed.js';
import { sharesContact } from './swipe-chat-guard.js';
import { swipeNoticeEmail } from './swipe-emails.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { NOW_PUBLISHING, publishingProblem } from './swipe-flash.service.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeNowRepository } from './swipe-now.repository.js';
import {
  NOW_CHOICES_MAX,
  NOW_LIST_MAX,
  NOW_MIN_PEOPLE,
  NOW_SAFETY_MS,
  NOW_STARTS_PER_DAY,
  changesFilters,
  fitsBothWays,
  type NowIntention,
} from './swipe-now.rules.js';
import type { NowInterestInput, StartNowInput } from './swipe-now.schemas.js';
import { SwipePushService } from './swipe-push.service.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SwipeSocialService } from './swipe-social.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRE_EVERY_MS = 60_000;
const COUNTERS_EVERY_MS = 60 * 60 * 1000;

/** The caller's own availability. */
export interface MyNowView {
  id: string;
  cityId: string;
  intention: NowIntention;
  line: string | null;
  expiresAt: string;
}

/** A card: no age, no distance, never the user id. */
export interface NowCardView {
  id: string;
  nickname: string;
  /** The person's real badge: the verification is not asked of anyone to be on. */
  verified: boolean;
  gender: string | null;
  intention: NowIntention;
  line: string | null;
  photoId: string;
}

export interface NowListView {
  mine: MyNowView | null;
  waiting: boolean;
  items: NowCardView[];
}

export interface NowInterestView {
  match: { id: string; nickname: string } | null;
}

export interface AdminNowView {
  id: string;
  userId: string;
  nickname: string;
  cityId: string;
  cityName: string;
  countryCode: string;
  intention: NowIntention;
  line: string | null;
  startedAt: string;
  expiresAt: string;
  reviewedAt: string | null;
}

const toMine = (row: SwipeAvailability): MyNowView => ({
  id: row.id,
  cityId: row.cityId,
  intention: row.intention,
  line: row.line,
  expiresAt: row.expiresAt.toISOString(),
});

/** Now: availability in a city, and the list of people who fit both ways. */
@Injectable()
export class SwipeNowService
  implements OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, ProfileLock
{
  private readonly logger = new Logger(SwipeNowService.name);
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly repository: SwipeNowRepository,
    private readonly flash: SwipeFlashRepository,
    private readonly social: SwipeSocialService,
    private readonly config: AppConfigService,
    private readonly locks: ProfileLocks,
    private readonly swipeRepo: SwipeRepository,
    private readonly metrics: SwipeSocialMetricsService,
    private readonly notices: SwipeNoticesService,
    private readonly activity: ActivityService,
    private readonly push: SwipePushService,
    private readonly mail: MailService,
  ) {}

  onModuleInit(): void {
    this.locks.register(this);
  }

  // ---- The lock of the filters ----------------------------------------------------

  /**
   * Refuses (HTTP 409 `NOW_ACTIVE`) a change of the person's gender, `seeking`, age range, country or
   * "only my country" while their availability is on, in the transaction that writes it; the same
   * value passes. It applies only while Now is on **for them**: with Now off (not ready, killed,
   * its ceiling `OFF`) it does nothing and costs no query, and with their city off or not open to
   * them the change passes. The team's correction of an age (`byTeam`) is never refused and ends
   * the availability instead. The locks are taken in the standard lock order (see `lockOn`).
   */
  async assertUnlocked(
    tx: Prisma.TransactionClient,
    userId: string,
    changes: ProfileChanges,
  ): Promise<void> {
    if (await this.social.nowOff()) return;
    const held = await this.repository.lockOn(tx, userId);
    if (!held || !changesFilters(changes, held)) return;
    if (changes.byTeam) {
      // What the member shows has changed, so the availability ends with it (a hidden row stays).
      await this.repository.endMine(tx, userId);
      return;
    }
    if (!(await this.social.nowCityOn(held.cityId, { id: userId, role: held.role }, tx))) return;
    throw new ConflictException({
      detail: 'Stop Now first: your filters cannot change while it is on',
      code: 'NOW_ACTIVE',
    });
  }

  /** `PUT /swipe/profile`: the profile's own fields, under the same lock while Now can be on. */
  async updateProfileGuarded(userId: string, data: Prisma.SwipeProfileUncheckedUpdateInput) {
    const changes: ProfileChanges = {
      seeking: Array.isArray(data.seeking) ? (data.seeking as string[]) : undefined,
      ageMin: typeof data.ageMin === 'number' ? data.ageMin : undefined,
      ageMax: typeof data.ageMax === 'number' ? data.ageMax : undefined,
      sameCountry: typeof data.sameCountry === 'boolean' ? data.sameCountry : undefined,
    };
    // With Now off for everybody there is nothing to lock: the one update it always was.
    if (await this.social.nowOff()) return this.repository.updateProfile(userId, data);
    return this.repository.updateProfile(userId, data, (tx) =>
      this.assertUnlocked(tx, userId, changes),
    );
  }

  // ---- Jobs: they only tidy; expiry is enforced on every read ------------------------------------

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.every(EXPIRE_EVERY_MS, async () => {
      const now = new Date();
      await this.repository.deleteEnded(now);
      await this.repository.deleteLostStanding(now);
    });
    this.every(COUNTERS_EVERY_MS, async () => {
      await this.repository.clearOldCounters(new Date(Date.now() - DAY_MS));
    });
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  private every(ms: number, job: () => Promise<void>): void {
    const timer = setInterval(() => {
      job().catch((error: unknown) => this.logger.error(`Now job failed: ${String(error)}`));
    }, ms);
    timer.unref();
    this.timers.push(timer);
  }

  /** The jobs' work, for the tests: ended availabilities, lost standing and old counters. */
  async tidy(now = new Date()): Promise<void> {
    await this.repository.deleteEnded(now);
    await this.repository.deleteLostStanding(now);
    await this.repository.clearOldCounters(new Date(now.getTime() - DAY_MS));
  }

  // ---- Routes ------------------------------------------------------------------------------------

  async cities(
    user: AuthUser,
  ): Promise<{ items: { id: string; name: string; countryCode: string }[] }> {
    // The entry gate of every route of the feature: 409 not entered, 403 suspended.
    assertAllowedProfile(await this.repository.profile(user.id), new Date());
    return { items: await this.repository.cities(await this.social.openNowCities(user)) };
  }

  /** A city that is off for the caller answers as if it did not exist. */
  private async assertCityOn(cityId: string, user: AuthUser): Promise<void> {
    if (!(await this.social.nowCityOn(cityId, user))) throw new NotFoundException();
  }

  async start(user: AuthUser, input: StartNowInput, now = new Date()): Promise<MyNowView> {
    await this.assertCityOn(input.cityId, user);
    const problem = publishingProblem(
      await this.flash.authorState(user.id, now),
      now,
      NOW_PUBLISHING,
    );
    if (problem) throw problem;
    if (input.line && sharesContact(input.line)) {
      throw new BadRequestException({
        errors: [{ path: 'line', message: 'Do not write contact details, a place or an address' }],
      });
    }
    const result = await this.repository.start(
      {
        userId: user.id,
        cityId: input.cityId,
        intention: input.intention,
        line: input.line ?? null,
        minutes: input.minutes,
      },
      NOW_STARTS_PER_DAY,
      (state, at) => publishingProblem(state, at, NOW_PUBLISHING),
    );
    if ('gone' in result) throw new ForbiddenException('Publishing is not available');
    if ('refusal' in result) throw result.refusal;
    if ('blocked' in result) {
      throw new ConflictException({
        detail:
          result.blocked === 'HIDDEN'
            ? 'You cannot start again until your last availability has ended'
            : 'You are already on',
        code: result.blocked === 'HIDDEN' ? 'NOW_HIDDEN' : 'NOW_ACTIVE',
      });
    }
    if ('limit' in result) {
      throw new HttpException(
        'You have started Now as often as you can today: try again tomorrow',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    void this.metrics.record('now.started', now);
    void this.metrics.record(`now.minutes_${input.minutes}`, now);
    return toMine(result.availability);
  }

  /** Stop never waits for a gate: it works whatever the stage, the terms or a suspension. */
  stop(userId: string): Promise<void> {
    return this.repository.stop(userId);
  }

  async list(user: AuthUser, now = new Date()): Promise<NowListView> {
    const problem = publishingProblem(
      await this.flash.authorState(user.id, now),
      now,
      NOW_PUBLISHING,
    );
    if (problem) throw problem;
    const mine = await this.repository.mine(user.id, now);
    // A hidden one is not on: it sees nothing.
    if (!mine || mine.hiddenAt) return { mine: null, waiting: false, items: [] };
    await this.assertCityOn(mine.cityId, user);
    const view = toMine(mine);
    const [filters, people] = await Promise.all([
      this.repository.filtersOf(user.id),
      this.repository.peopleOn(mine.cityId, user.id, now),
    ]);
    if (!filters) return { mine: view, waiting: true, items: [] };
    const fitting = people.filter((person) => fitsBothWays(filters, person.filters, now));
    // The minimum counts everybody who fits, the answered and the matched too, so answering
    // cards never empties the list or says how many are on.
    if (fitting.length < NOW_MIN_PEOPLE) return { mine: view, waiting: true, items: [] };
    const [answered, matched] = await Promise.all([
      this.repository.answeredBy(mine.id),
      this.repository.matchedWith(user.id),
    ]);
    // The 30 are chosen first and only then are their photos read.
    const chosen = fitting
      .filter((person) => !answered.has(person.availabilityId) && !matched.has(person.userId))
      .slice(0, NOW_LIST_MAX);
    const photos = await this.repository.photosOf(chosen.map((person) => person.userId));
    // A card whose photo went in between is left out: a card never shows without a photo.
    const items = chosen.flatMap((person): NowCardView[] => {
      const photoId = photos.get(person.userId);
      if (!photoId) return [];
      return [
        {
          id: person.availabilityId,
          nickname: person.nickname,
          verified: person.verified,
          gender: person.filters.gender,
          intention: person.intention,
          line: person.line,
          photoId,
        },
      ];
    });
    return { mine: view, waiting: false, items };
  }

  /**
   * Records interest or pass on a Now card. Both availabilities must be live, in the same open city,
   * compatible both ways, unblocked, and not already matched. When both express interest, creates a
   * match with a 48-hour safety advice window (`safetyUntil`).
   */
  async interest(
    user: AuthUser,
    targetAvailabilityId: string,
    input: NowInterestInput,
    now = new Date(),
  ): Promise<NowInterestView> {
    const problem = publishingProblem(
      await this.flash.authorState(user.id, now),
      now,
      NOW_PUBLISHING,
    );
    if (problem) throw problem;

    const mine = await this.repository.mine(user.id, now);
    if (!mine || mine.hiddenAt) throw new NotFoundException();
    await this.assertCityOn(mine.cityId, user);
    if (mine.id === targetAvailabilityId) throw new NotFoundException();

    const [filters, target] = await Promise.all([
      this.repository.filtersOf(user.id),
      this.repository.findCardTarget(targetAvailabilityId, user.id, mine.cityId, now),
    ]);
    if (!filters || !target || !fitsBothWays(filters, target.filters, now)) {
      throw new NotFoundException();
    }

    const existingMatches = await this.repository.matchedWith(user.id);
    if (existingMatches.has(target.userId)) throw new NotFoundException();

    const choice = await this.repository.recordChoice(
      mine.id,
      target.availabilityId,
      input.interested,
      NOW_CHOICES_MAX,
      now,
    );
    if (choice.status === 'gone') throw new NotFoundException();
    if (choice.status === 'limit') {
      throw new HttpException(
        'You have answered as many cards as you can in this session',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (choice.newlyCreated && input.interested) {
      void this.metrics.record('now.interest', now);
    }

    if (!choice.mutual) return { match: null };

    const safetyUntil = new Date(now.getTime() + NOW_SAFETY_MS);
    const created = await this.swipeRepo.createMatchWithMeta(user.id, target.userId, {
      now,
      safetyUntil,
    });
    if (!created) return { match: null };

    if (created.created) {
      void this.metrics.record('now.match', now);
      void this.notifyMatchUser(user.id, now);
      void this.notifyMatchUser(target.userId, now);
    }

    return { match: { id: created.match.id, nickname: target.nickname } };
  }

  /** Reports a Now card: stores snapshot, skips card for reporter, and hides on MINOR. */
  async reportCard(
    reporterId: string,
    input: { availabilityId: string; reason: SwipeReportReason; details: string | null },
    now = new Date(),
  ): Promise<{ report: SwipeReport; reportedId: string; nickname: string; hid: boolean } | null> {
    const mine = await this.repository.mine(reporterId, now);
    if (!mine || mine.hiddenAt || mine.id === input.availabilityId) return null;

    const [filters, target] = await Promise.all([
      this.repository.filtersOf(reporterId),
      this.repository.findCardTarget(input.availabilityId, reporterId, mine.cityId, now),
    ]);
    if (!filters || !target || !fitsBothWays(filters, target.filters, now)) return null;

    const saved = await this.repository.reportNowAvailability(
      {
        reporterId,
        reporterAvailabilityId: mine.id,
        reportedId: target.userId,
        targetAvailabilityId: target.availabilityId,
        reason: input.reason,
        details: input.details,
        nickname: target.nickname,
      },
      now,
    );
    if (!saved) return null;

    void this.metrics.record('now.reported', now);

    if (saved.hid) {
      await this.notices.recordNotice(
        {
          userId: target.userId,
          kind: 'NOW_HIDDEN',
          flashRef: null,
          reason: null,
          ruleText: 'Swipe rules on Now availability',
          automatic: true,
          facts:
            'Your Now availability was reported for a possible breach of the rules and hidden until a person reviews it.',
        },
        { now },
      );
    }

    return {
      report: saved.report,
      reportedId: target.userId,
      nickname: target.nickname,
      hid: saved.hid,
    };
  }

  // ---- Admin moderation --------------------------------------------------------------------------

  async adminListLive(now = new Date()): Promise<{ items: AdminNowView[] }> {
    const rows = await this.repository.listLiveAdmin(now);
    return {
      items: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        nickname: row.nickname,
        cityId: row.cityId,
        cityName: row.cityName,
        countryCode: row.countryCode,
        intention: row.intention,
        line: row.line,
        startedAt: row.startedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
      })),
    };
  }

  async adminMarkReviewed(actor: AuthUser, id: string, now = new Date()): Promise<void> {
    const updated = await this.repository.markReviewedAdmin(id, now);
    if (!updated) throw new NotFoundException('Availability not found');
    await this.activity.record(actor, {
      action: 'swipe.now_reviewed',
      targetId: updated.id,
      targetLabel: updated.id,
      details: { userId: updated.userId },
    });
  }

  async adminEnd(
    actor: AuthUser,
    id: string,
    reason: string | undefined,
    now = new Date(),
  ): Promise<void> {
    const ended = await this.repository.endAdmin(id, now);
    if (!ended) throw new NotFoundException('Availability not found');
    await this.notices.recordNotice(
      {
        userId: ended.userId,
        kind: 'NOW_HIDDEN',
        flashRef: null,
        reason: reason ?? 'Ended by moderation review',
        ruleText: 'Swipe rules on Now availability',
        automatic: false,
        facts: reason
          ? `Your Now availability was ended by the team: ${reason}.`
          : 'Your Now availability was ended by the team after review.',
      },
      { now },
    );
    await this.activity.record(actor, {
      action: 'swipe.now_ended',
      targetId: ended.id,
      targetLabel: ended.id,
      details: { userId: ended.userId, cityId: ended.cityId, reason: reason ?? null },
    });
  }

  private async notifyMatchUser(userId: string, now: Date): Promise<void> {
    try {
      const user = await this.swipeRepo.recipient(userId);
      if (!user || isSuspended(user.swipeProfile, now)) return;
      void this.push.notify(userId, 'match');
      if (user.swipeProfile?.emailAlerts === false) return;
      await this.mail.send(
        swipeNoticeEmail(
          user.email,
          toApiLocale(user.locale),
          'match',
          null,
          this.config.webappUrl('swipe'),
          this.config.siteUrl,
        ),
      );
    } catch (error) {
      this.logger.error(`Now match notice not sent: ${String(error)}`);
    }
  }
}
