import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../common/unique-violation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { SocialFeature, SocialStage } from './swipe-social.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

export interface SwitchRow {
  feature: SocialFeature;
  stage: SocialStage;
  updatedAt: Date;
  updatedById: string | null;
}

export interface CityRow {
  id: string;
  countryCode: string;
  name: string;
  stage: SocialStage;
  createdAt: Date;
}

export interface InviteRow {
  userId: string;
  feature: SocialFeature;
  createdAt: Date;
  byId: string | null;
  user: { email: string; name: string };
}

/** The social switch's tables: the stage per feature, the invitations and Now's cities. */
@Injectable()
export class SwipeSocialRepository {
  constructor(private readonly prisma: PrismaService) {}

  async switches(): Promise<SwitchRow[]> {
    return this.prisma.swipeSocialSwitch.findMany();
  }

  async cityStages(): Promise<{ id: string; stage: SocialStage }[]> {
    return this.prisma.swipeNowCity.findMany({ select: { id: true, stage: true } });
  }

  /**
   * Sets the stage and says what it was. The row is made if missing and locked, so two changes
   * made together each report the stage the other left.
   */
  async setStage(
    feature: SocialFeature,
    stage: SocialStage,
    byId: string,
  ): Promise<{ previous: SocialStage; row: SwitchRow }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO swipe_social_switches (feature, stage, updated_at)
        VALUES (${feature}::"SwipeSocialFeature", 'OFF', now()) ON CONFLICT (feature) DO NOTHING`;
      const locked = await tx.$queryRaw<{ stage: SocialStage }[]>`SELECT stage::text AS stage
        FROM swipe_social_switches WHERE feature = ${feature}::"SwipeSocialFeature" FOR UPDATE`;
      const row = await tx.swipeSocialSwitch.update({
        where: { feature },
        data: { stage, updatedById: byId },
      });
      return { previous: locked[0]?.stage ?? 'OFF', row };
    });
  }

  /** Which of the features the person is invited to. */
  async invitedTo(userId: string, db: Db = this.prisma): Promise<SocialFeature[]> {
    const rows = await db.swipeSocialInvite.findMany({
      where: { userId },
      select: { feature: true },
    });
    return rows.map((row) => row.feature);
  }

  async invites(feature?: SocialFeature): Promise<InviteRow[]> {
    return this.prisma.swipeSocialInvite.findMany({
      where: feature ? { feature } : undefined,
      orderBy: [{ createdAt: 'desc' }, { userId: 'asc' }],
      include: { user: { select: { email: true, name: true } } },
    });
  }

  async userIdByEmail(email: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    return user?.id ?? null;
  }

  async userExists(id: string): Promise<boolean> {
    return (await this.prisma.user.count({ where: { id } })) > 0;
  }

  /** True when the invitation is new. */
  async addInvite(userId: string, feature: SocialFeature, byId: string): Promise<boolean> {
    const { count } = await this.prisma.swipeSocialInvite.createMany({
      data: [{ userId, feature, byId }],
      skipDuplicates: true,
    });
    return count > 0;
  }

  async removeInvite(userId: string, feature: SocialFeature): Promise<boolean> {
    const { count } = await this.prisma.swipeSocialInvite.deleteMany({
      where: { userId, feature },
    });
    return count > 0;
  }

  async cities(): Promise<CityRow[]> {
    return this.prisma.swipeNowCity.findMany({
      orderBy: [{ countryCode: 'asc' }, { name: 'asc' }],
    });
  }

  /** The new city, or null when it is already on the list. */
  async addCity(data: { id: string; countryCode: string; name: string }): Promise<CityRow | null> {
    try {
      return await this.prisma.swipeNowCity.create({ data });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async importCities(data: { id: string; countryCode: string; name: string }[]): Promise<number> {
    const { count } = await this.prisma.swipeNowCity.createMany({ data, skipDuplicates: true });
    return count;
  }

  /** Sets a city's stage and says what it was, or null when there is no such city. */
  async setCityStage(
    id: string,
    stage: SocialStage,
  ): Promise<{ previous: SocialStage; row: CityRow } | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ stage: SocialStage }[]>`SELECT stage::text AS stage
        FROM swipe_now_cities WHERE id = ${id} FOR UPDATE`;
      if (!locked[0]) return null;
      const row = await tx.swipeNowCity.update({ where: { id }, data: { stage } });
      return { previous: locked[0].stage, row };
    });
  }
}
