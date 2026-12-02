import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import type { AddInviteInput, ImportCitiesInput } from './swipe-social.schemas.js';
import {
  SOCIAL_FEATURES,
  SOCIAL_READY,
  featureKey,
  higherStage,
  lowerStage,
  needsLaunchOk,
  nowCityId,
  stageAllows,
  type SocialFeature,
  type SocialReady,
  type SocialStage,
} from './swipe-social.rules.js';
import {
  SwipeSocialRepository,
  type CityRow,
  type InviteRow,
  type SwitchRow,
} from './swipe-social.repository.js';

/** How long the stages are kept in memory; every write drops them at once. */
export const SWITCH_CACHE_MS = 5000;

interface Snapshot {
  stages: Record<SocialFeature, SocialStage>;
  cities: { id: string; stage: SocialStage }[];
}

export interface SocialStatus {
  flash: boolean;
  now: boolean;
  live: boolean;
}

export interface SwitchView {
  feature: SocialFeature;
  /** What was stored: the stage the team set. */
  stage: SocialStage;
  /** What applies now: OFF while the feature is not ready or is killed. */
  effectiveStage: SocialStage;
  ready: boolean;
  launchConfirmed: boolean;
  killed: boolean;
  updatedAt: string | null;
  updatedById: string | null;
}

export interface InviteView {
  userId: string;
  email: string;
  name: string;
  feature: SocialFeature;
  createdAt: string;
  byId: string | null;
}

export interface CityView {
  id: string;
  countryCode: string;
  name: string;
  stage: SocialStage;
  createdAt: string;
}

const toCity = (row: CityRow): CityView => ({
  id: row.id,
  countryCode: row.countryCode,
  name: row.name,
  stage: row.stage,
  createdAt: row.createdAt.toISOString(),
});

const toInvite = (row: InviteRow): InviteView => ({
  userId: row.userId,
  email: row.user.email,
  name: row.user.name,
  feature: row.feature,
  createdAt: row.createdAt.toISOString(),
  byId: row.byId,
});

/**
 * Swipe social's switch. Stages are read from the database through a
 * 5-second cache that every write drops. Nothing leaves OFF while the feature is not ready or is
 * killed at boot, and INVITED and EVERYONE also need the owner's confirmation.
 */
@Injectable()
export class SwipeSocialService {
  private cache: { at: number; value: Snapshot } | null = null;
  private loading: Promise<Snapshot> | null = null;
  /** Bumped by every write, so a read that started before it never fills the cache. */
  private generation = 0;

  constructor(
    private readonly repository: SwipeSocialRepository,
    private readonly config: AppConfigService,
    private readonly activity: ActivityService,
    @Inject(SOCIAL_READY) private readonly ready: SocialReady,
  ) {}

  // ---- Reading the switch ------------------------------------------------------------------------

  private async snapshot(): Promise<Snapshot> {
    const cached = this.cache;
    if (cached && Date.now() - cached.at < SWITCH_CACHE_MS) return cached.value;
    if (this.loading) return this.loading;
    const generation = this.generation;
    const startedAt = Date.now();
    const load = (async (): Promise<Snapshot> => {
      const [rows, cities] = await Promise.all([
        this.repository.switches(),
        this.repository.cityStages(),
      ]);
      const stages: Snapshot['stages'] = { FLASH: 'OFF', NOW: 'OFF', LIVE: 'OFF' };
      for (const row of rows) stages[row.feature] = row.stage;
      const value = { stages, cities };
      if (generation === this.generation) this.cache = { at: startedAt, value };
      return value;
    })();
    this.loading = load;
    try {
      return await load;
    } finally {
      if (this.loading === load) this.loading = null;
    }
  }

  private invalidate(): void {
    this.generation += 1;
    this.cache = null;
    this.loading = null;
  }

  /** Runs a change and drops the cache whatever happens to it. */
  private async write<T>(change: () => Promise<T>): Promise<T> {
    try {
      return await change();
    } finally {
      this.invalidate();
    }
  }

  private isReady(feature: SocialFeature): boolean {
    return this.ready[featureKey(feature)];
  }

  private isKilled(feature: SocialFeature): boolean {
    return this.config.socialKill.includes(featureKey(feature));
  }

  private isLaunchConfirmed(feature: SocialFeature): boolean {
    return this.config.socialLaunchOk.includes(featureKey(feature));
  }

  /** A feature that is not ready or is killed is OFF whatever the database says. */
  private isDisabled(feature: SocialFeature): boolean {
    return !this.isReady(feature) || this.isKilled(feature);
  }

  /**
   * The stage that applies to a feature: OFF unless it is ready and not killed, and no higher
   * than TEAM until the owner has confirmed the launch.
   */
  private effective(feature: SocialFeature, stage: SocialStage): SocialStage {
    if (this.isDisabled(feature)) return 'OFF';
    return needsLaunchOk(stage) && !this.isLaunchConfirmed(feature) ? 'TEAM' : stage;
  }

  /** The feature's own stage that applies now: OFF while it is not ready or is killed. */
  async stageOf(feature: SocialFeature): Promise<SocialStage> {
    if (this.isDisabled(feature)) return 'OFF';
    return this.effective(feature, (await this.snapshot()).stages[feature]);
  }

  /** The highest stage the feature has anywhere: Flash's own, Now's best city under its ceiling. */
  private async reach(feature: SocialFeature): Promise<SocialStage> {
    if (this.isDisabled(feature)) return 'OFF';
    const snapshot = await this.snapshot();
    const own = this.effective(feature, snapshot.stages[feature]);
    if (feature === 'FLASH' || feature === 'LIVE') return own;
    return snapshot.cities.reduce<SocialStage>(
      (best, city) => higherStage(best, lowerStage(own, city.stage)),
      'OFF',
    );
  }

  private async statusFor(
    user: AuthUser,
    features: readonly SocialFeature[],
  ): Promise<Record<SocialFeature, boolean>> {
    const admin = user.role === 'ADMIN';
    const reach = new Map(
      await Promise.all(
        features.map(async (feature) => [feature, await this.reach(feature)] as const),
      ),
    );
    const needInvites = !admin && [...reach.values()].includes('INVITED');
    const invited = needInvites ? await this.repository.invitedTo(user.id) : [];
    const result = { FLASH: false, NOW: false, LIVE: false };
    for (const feature of features) {
      result[feature] = stageAllows(reach.get(feature) ?? 'OFF', {
        admin,
        invited: invited.includes(feature),
      });
    }
    return result;
  }

  /** Whether the feature is on for this caller (Now: in at least one city). */
  async isOn(feature: SocialFeature, user: AuthUser): Promise<boolean> {
    return (await this.statusFor(user, [feature]))[feature];
  }

  /** The ids of the Now cities that let this caller in: the lower of the ceiling and the city's stage. */
  async openNowCities(
    user: Pick<AuthUser, 'id' | 'role'>,
    tx?: Prisma.TransactionClient,
  ): Promise<string[]> {
    if (this.isDisabled('NOW')) return [];
    const snapshot = await this.snapshot();
    const ceiling = this.effective('NOW', snapshot.stages.NOW);
    const staged = snapshot.cities
      .map((city) => ({ id: city.id, stage: lowerStage(ceiling, city.stage) }))
      .filter((city) => city.stage !== 'OFF');
    if (staged.length === 0) return [];
    const admin = user.role === 'ADMIN';
    const invited =
      !admin && staged.some((city) => city.stage === 'INVITED')
        ? (await this.repository.invitedTo(user.id, tx)).includes('NOW')
        : false;
    return staged
      .filter((city) => stageAllows(city.stage, { admin, invited }))
      .map((city) => city.id);
  }

  /**
   * Whether Now is off for everybody: not ready, killed or its ceiling `OFF`. Answered from the
   * cached switch, so asking costs no query while everything is off.
   */
  async nowOff(): Promise<boolean> {
    return (await this.stageOf('NOW')) === 'OFF';
  }

  /** Whether Now is on in this city for this caller; a city that is off answers as if it did not exist. */
  async nowCityOn(
    cityId: string,
    user: Pick<AuthUser, 'id' | 'role'>,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    return (await this.openNowCities(user, tx)).includes(cityId);
  }

  /** `social` of `GET /swipe/me`. */
  async social(user: AuthUser): Promise<SocialStatus> {
    const status = await this.statusFor(user, SOCIAL_FEATURES);
    return { flash: status.FLASH, now: status.NOW, live: status.LIVE };
  }

  // ---- The team's routes -------------------------------------------------------------------------

  private view(feature: SocialFeature, row: SwitchRow | undefined): SwitchView {
    const stage = row?.stage ?? 'OFF';
    return {
      feature,
      stage,
      effectiveStage: this.effective(feature, stage),
      ready: this.isReady(feature),
      launchConfirmed: this.isLaunchConfirmed(feature),
      killed: this.isKilled(feature),
      updatedAt: row?.updatedAt.toISOString() ?? null,
      updatedById: row?.updatedById ?? null,
    };
  }

  /** Read from the database, never from the cache. */
  async switches(): Promise<{ items: SwitchView[] }> {
    const rows = await this.repository.switches();
    return {
      items: SOCIAL_FEATURES.map((feature) =>
        this.view(
          feature,
          rows.find((row) => row.feature === feature),
        ),
      ),
    };
  }

  /** What may be set: OFF always; anything else needs the feature ready, not killed, confirmed. */
  private assertCanSet(feature: SocialFeature, stage: SocialStage): void {
    if (stage === 'OFF') return;
    if (!this.isReady(feature)) {
      throw new ConflictException({
        detail:
          'The feature is not ready: its moderation, holding, export and deletion are missing',
        code: 'NOT_READY',
      });
    }
    if (this.isKilled(feature)) {
      throw new ConflictException({
        detail: 'The feature is switched off at boot (SWIPE_SOCIAL_KILL)',
        code: 'KILLED',
      });
    }
    if (needsLaunchOk(stage) && !this.isLaunchConfirmed(feature)) {
      throw new ConflictException({
        detail: 'The launch is not confirmed: list the feature in SWIPE_SOCIAL_LAUNCH_OK',
        code: 'LAUNCH_NOT_CONFIRMED',
      });
    }
  }

  async setStage(actor: AuthUser, feature: SocialFeature, stage: SocialStage): Promise<SwitchView> {
    this.assertCanSet(feature, stage);
    const { previous, row } = await this.write(() =>
      this.repository.setStage(feature, stage, actor.id),
    );
    await this.activity.record(actor, {
      action: 'swipe.social_switch',
      targetId: feature,
      targetLabel: feature,
      details: { feature, from: previous, to: stage },
    });
    return this.view(feature, row);
  }

  async invites(feature?: SocialFeature): Promise<{ items: InviteView[] }> {
    return { items: (await this.repository.invites(feature)).map(toInvite) };
  }

  async invite(
    actor: AuthUser,
    input: AddInviteInput,
  ): Promise<{ userId: string; feature: SocialFeature; created: boolean }> {
    const userId =
      input.userId ?? (input.email ? await this.repository.userIdByEmail(input.email) : null);
    if (!userId || !(await this.repository.userExists(userId))) {
      throw new NotFoundException('No such account');
    }
    const created = await this.write(() =>
      this.repository.addInvite(userId, input.feature, actor.id),
    );
    if (created) {
      await this.activity.record(actor, {
        action: 'swipe.social_invite',
        targetId: userId,
        details: { feature: input.feature, change: 'added' },
      });
    }
    return { userId, feature: input.feature, created };
  }

  async uninvite(actor: AuthUser, userId: string, feature: SocialFeature): Promise<void> {
    if (!(await this.write(() => this.repository.removeInvite(userId, feature)))) {
      throw new NotFoundException('No such invitation');
    }
    await this.activity.record(actor, {
      action: 'swipe.social_invite',
      targetId: userId,
      details: { feature, change: 'removed' },
    });
  }

  async cities(): Promise<{ items: CityView[] }> {
    return { items: (await this.repository.cities()).map(toCity) };
  }

  async addCity(actor: AuthUser, input: { countryCode: string; name: string }): Promise<CityView> {
    const id = nowCityId(input.countryCode, input.name);
    if (!id) throw new BadRequestException('The name needs letters or digits');
    const name = input.name.trim();
    const city = await this.write(() =>
      this.repository.addCity({ id, countryCode: input.countryCode, name }),
    );
    if (!city) throw new ConflictException('That city is already on the list');
    await this.activity.record(actor, {
      action: 'swipe.social_city',
      targetId: id,
      targetLabel: name,
      details: { change: 'created' },
    });
    return toCity(city);
  }

  async importCities(
    actor: AuthUser,
    input: ImportCitiesInput,
  ): Promise<{ created: number; skipped: number; invalid: number }> {
    const rows = new Map<string, { id: string; countryCode: string; name: string }>();
    let invalid = 0;
    for (const item of input.items) {
      const id = nowCityId(item.countryCode, item.name);
      if (!id) invalid += 1;
      else if (!rows.has(id)) rows.set(id, { id, countryCode: item.countryCode, name: item.name });
    }
    const created = await this.write(() => this.repository.importCities([...rows.values()]));
    const skipped = input.items.length - invalid - created;
    await this.activity.record(actor, {
      action: 'swipe.social_city',
      details: { change: 'imported', created, skipped, invalid },
    });
    return { created, skipped, invalid };
  }

  async setCityStage(actor: AuthUser, id: string, stage: SocialStage): Promise<CityView> {
    this.assertCanSet('NOW', stage);
    const result = await this.write(() => this.repository.setCityStage(id, stage));
    if (!result) throw new NotFoundException('No such city');
    await this.activity.record(actor, {
      action: 'swipe.social_city',
      targetId: id,
      targetLabel: result.row.name,
      details: { change: 'stage', from: result.previous, to: stage },
    });
    return toCity(result.row);
  }
}
