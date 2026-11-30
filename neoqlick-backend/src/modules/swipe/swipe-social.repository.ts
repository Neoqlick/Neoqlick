import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { SocialFeature, SocialStage } from './swipe-social.rules.js';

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

  /** Sets the stage and says what it was, in one transaction. */
  async setStage(
    feature: SocialFeature,
    stage: SocialStage,
    byId: string,
  ): Promise<{ previous: SocialStage; row: SwitchRow }> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.swipeSocialSwitch.findUnique({ where: { feature } });
      const row = await tx.swipeSocialSwitch.upsert({
        where: { feature },
        create: { feature, stage, updatedById: byId },
        update: { stage, updatedById: byId },
      });
      return { previous: before?.stage ?? 'OFF', row };
    });
  }

  /** Which of the features the person is invited to. */
  async invitedTo(userId: string): Promise<SocialFeature[]> {
    const rows = await this.prisma.swipeSocialInvite.findMany({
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
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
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

  /** True when the city is new. */
  async addCity(data: { id: string; countryCode: string; name: string }): Promise<boolean> {
    const { count } = await this.prisma.swipeNowCity.createMany({
      data: [data],
      skipDuplicates: true,
    });
    return count > 0;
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
      const before = await tx.swipeNowCity.findUnique({ where: { id } });
      if (!before) return null;
      const row = await tx.swipeNowCity.update({ where: { id }, data: { stage } });
      return { previous: before.stage, row };
    });
  }
}
