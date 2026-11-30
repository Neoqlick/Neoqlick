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
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeAvailability } from '../../generated/prisma/client.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { publishingProblem } from './swipe-flash.service.js';
import { SwipeNowRepository } from './swipe-now.repository.js';
import {
  NOW_LIST_MAX,
  NOW_MIN_PEOPLE,
  NOW_STARTS_PER_DAY,
  fitsBothWays,
  type NowIntention,
} from './swipe-now.rules.js';
import type { StartNowInput } from './swipe-now.schemas.js';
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
  verified: true;
  gender: string | null;
  intention: NowIntention;
  line: string | null;
  photoId: string | null;
}

export interface NowListView {
  mine: MyNowView | null;
  waiting: boolean;
  items: NowCardView[];
}

const toMine = (row: SwipeAvailability): MyNowView => ({
  id: row.id,
  cityId: row.cityId,
  intention: row.intention,
  line: row.line,
  expiresAt: row.expiresAt.toISOString(),
});

/** Now (architecture 6.2.1): availability in a city, and the list of people who fit both ways. */
@Injectable()
export class SwipeNowService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeNowService.name);
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly repository: SwipeNowRepository,
    private readonly flash: SwipeFlashRepository,
    private readonly social: SwipeSocialService,
    private readonly config: AppConfigService,
  ) {}

  // ---- Jobs: they only tidy; expiry is enforced on every read ------------------------------------

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.every(EXPIRE_EVERY_MS, async () => {
      await this.repository.deleteEnded(new Date());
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

  /** The job's work, for the tests: ended availabilities and old counters. */
  async tidy(now = new Date()): Promise<void> {
    await this.repository.deleteEnded(now);
    await this.repository.clearOldCounters(new Date(now.getTime() - DAY_MS));
  }

  // ---- Routes ------------------------------------------------------------------------------------

  async cities(
    user: AuthUser,
  ): Promise<{ items: { id: string; name: string; countryCode: string }[] }> {
    return { items: await this.repository.cities(await this.social.openNowCities(user)) };
  }

  /** A city that is off for the caller answers as if it did not exist. */
  private async assertCityOn(cityId: string, user: AuthUser): Promise<void> {
    if (!(await this.social.nowCityOn(cityId, user))) throw new NotFoundException();
  }

  async start(user: AuthUser, input: StartNowInput, now = new Date()): Promise<MyNowView> {
    await this.assertCityOn(input.cityId, user);
    const problem = publishingProblem(await this.flash.authorState(user.id, now), now);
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
      publishingProblem,
    );
    if ('gone' in result) throw new ForbiddenException('Publishing is not available');
    if ('refusal' in result) throw result.refusal;
    if ('blocked' in result) {
      throw new ConflictException(
        result.blocked === 'HIDDEN'
          ? 'You cannot start again until your last availability has ended'
          : 'You are already on',
      );
    }
    if ('limit' in result) {
      throw new HttpException(
        'You have started Now as often as you can today: try again tomorrow',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return toMine(result.availability);
  }

  /** Stop never waits for a gate: it works whatever the stage, the terms or a suspension. */
  stop(userId: string): Promise<void> {
    return this.repository.stop(userId);
  }

  async list(user: AuthUser, now = new Date()): Promise<NowListView> {
    const problem = publishingProblem(await this.flash.authorState(user.id, now), now);
    if (problem) throw problem;
    const mine = await this.repository.mine(user.id, now);
    // A hidden one is not on: it sees nothing (6.2.1.2).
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
    const items = fitting
      .filter((person) => !answered.has(person.availabilityId) && !matched.has(person.userId))
      .slice(0, NOW_LIST_MAX)
      .map((person): NowCardView => ({
        id: person.availabilityId,
        nickname: person.nickname,
        verified: true,
        gender: person.filters.gender,
        intention: person.intention,
        line: person.line,
        photoId: person.photoId,
      }));
    return { mine: view, waiting: false, items };
  }
}
