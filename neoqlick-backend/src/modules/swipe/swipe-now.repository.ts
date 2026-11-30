import { ConflictException, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma, SwipeAvailability } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { ProfileChanges, ProfileLock } from '../auth/profile-lock.js';
import { ProfileLocks } from '../auth/profile-lock.js';
import { SwipeFlashRepository, type AuthorState } from './swipe-flash.repository.js';
import {
  NOW_CITY_READ_MAX,
  startsToday,
  type NowFilters,
  type NowIntention,
} from './swipe-now.rules.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

export interface NewAvailability {
  userId: string;
  cityId: string;
  intention: NowIntention;
  line: string | null;
  minutes: number;
}

export type StartResult<R> =
  | { availability: SwipeAvailability }
  | { refusal: R }
  | { gone: true }
  | { blocked: 'ON' | 'HIDDEN' }
  | { limit: true };

/** A person who is on in a city, with what the list needs to judge and show them. */
export interface PersonOn {
  availabilityId: string;
  userId: string;
  intention: NowIntention;
  line: string | null;
  nickname: string;
  filters: NowFilters;
  photoId: string | null;
}

const asList = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? (value as string[]) : undefined;

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/** Now's tables, and the lock that stops filters changing while a person is on. */
@Injectable()
export class SwipeNowRepository implements ProfileLock, OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locks: ProfileLocks,
    private readonly flash: SwipeFlashRepository,
  ) {}

  onModuleInit(): void {
    this.locks.register(this);
  }

  // ---- The lock of the filters (Now rule 10) ----------------------------------------------------

  /**
   * Refuses (409 `NOW_ACTIVE`) a change of the person's gender, `seeking`, age range, country or
   * "only my country" while their availability is on; the same value passes. The account row is
   * locked first, then the profile row, then the availability is read: the order of a start. The
   * team's correction of an age (`byTeam`) passes instead and ends the availability.
   */
  async assertUnlocked(
    tx: Prisma.TransactionClient,
    userId: string,
    changes: ProfileChanges,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR KEY SHARE`;
    const locked = await tx.$queryRaw<
      { user_id: string }[]
    >`SELECT user_id FROM swipe_profiles WHERE user_id = ${userId}::uuid FOR UPDATE`;
    if (locked.length === 0) return;
    const now = new Date();
    const on = await tx.swipeAvailability.findFirst({
      where: { userId, expiresAt: { gt: now }, hiddenAt: null },
      select: { id: true },
    });
    if (!on) return;
    const [user, profile] = await Promise.all([
      tx.user.findUnique({
        where: { id: userId },
        select: { gender: true, country: true, birthYear: true },
      }),
      tx.swipeProfile.findUnique({ where: { userId } }),
    ]);
    const differs =
      (changes.gender !== undefined && changes.gender !== (user?.gender ?? null)) ||
      (changes.country !== undefined && changes.country !== (user?.country ?? null)) ||
      (changes.birthYear !== undefined && changes.birthYear !== (user?.birthYear ?? null)) ||
      (changes.seeking !== undefined && !sameSet(changes.seeking, profile?.seeking ?? [])) ||
      (changes.ageMin !== undefined && changes.ageMin !== profile?.ageMin) ||
      (changes.ageMax !== undefined && changes.ageMax !== profile?.ageMax) ||
      (changes.sameCountry !== undefined && changes.sameCountry !== profile?.sameCountry);
    if (differs && changes.byTeam) {
      // The team's correction is not the member's probing: it goes through, and what the member
      // shows changed, so the availability ends with it (a row the team hid is not read here).
      await tx.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
      return;
    }
    if (differs) {
      throw new ConflictException({
        detail: 'Stop Now first: your filters cannot change while it is on',
        code: 'NOW_ACTIVE',
      });
    }
  }

  /** `PUT /swipe/profile`: the profile's own fields, written under the same lock. */
  updateProfileGuarded(userId: string, data: Prisma.SwipeProfileUncheckedUpdateInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertUnlocked(tx, userId, {
        seeking: asList(data.seeking),
        ageMin: typeof data.ageMin === 'number' ? data.ageMin : undefined,
        ageMax: typeof data.ageMax === 'number' ? data.ageMax : undefined,
        sameCountry: typeof data.sameCountry === 'boolean' ? data.sameCountry : undefined,
      });
      return tx.swipeProfile.update({ where: { userId }, data });
    });
  }

  // ---- Start and stop ----------------------------------------------------------------------------

  /**
   * Starts Now in one transaction (6.2.1.5): the account row, then the profile row, then the
   * checks again with the time of the lock, the stale row deleted, the day's count and the insert.
   */
  async start<R>(
    input: NewAvailability,
    perDay: number,
    judge: (state: AuthorState, now: Date) => R | null,
  ): Promise<StartResult<R>> {
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM users WHERE id = ${input.userId}::uuid FOR KEY SHARE`;
      if (account.length === 0) return { gone: true as const };
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${input.userId}::uuid FOR UPDATE`;
      const now = new Date();
      const state = await this.flash.authorStateWith(tx, input.userId, now);
      const refusal = judge(state, now);
      if (refusal !== null) return { refusal };
      await tx.swipeAvailability.deleteMany({
        where: { userId: input.userId, expiresAt: { lte: now } },
      });
      const existing = await tx.swipeAvailability.findUnique({ where: { userId: input.userId } });
      if (existing) return { blocked: existing.hiddenAt ? ('HIDDEN' as const) : ('ON' as const) };
      const today = startsToday(
        state.profile?.nowStartedToday ?? null,
        state.profile?.nowCountSince ?? null,
        now,
      );
      if (today.count >= perDay) return { limit: true as const };
      await tx.swipeProfile.update({
        where: { userId: input.userId },
        data: { nowStartedToday: today.count + 1, nowCountSince: today.since ?? now },
      });
      const availability = await tx.swipeAvailability.create({
        data: {
          userId: input.userId,
          cityId: input.cityId,
          intention: input.intention,
          line: input.line,
          startedAt: now,
          expiresAt: new Date(now.getTime() + input.minutes * 60_000),
        },
      });
      return { availability };
    });
  }

  /**
   * Stops Now: the row goes, unless the team hid it: then only the line is blanked. Each statement
   * decides on the row as it stands when it runs (a row the job deleted or the team hid in
   * between is judged again), so any interleaving ends right and it never throws.
   */
  async stop(userId: string): Promise<void> {
    await this.prisma.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
    await this.prisma.swipeAvailability.updateMany({
      where: { userId, hiddenAt: { not: null } },
      data: { line: null },
    });
  }

  // ---- Reads -------------------------------------------------------------------------------------

  /** The person's availability that has not ended; a hidden one is returned with `hiddenAt`. */
  mine(userId: string, now: Date): Promise<SwipeAvailability | null> {
    return this.prisma.swipeAvailability.findFirst({
      where: { userId, expiresAt: { gt: now } },
    });
  }

  async cities(ids: string[]) {
    return this.prisma.swipeNowCity.findMany({
      where: { id: { in: ids } },
      orderBy: [{ countryCode: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, countryCode: true },
    });
  }

  async filtersOf(userId: string): Promise<NowFilters | null> {
    const profile = await this.prisma.swipeProfile.findUnique({ where: { userId } });
    return profile ? this.toFilters(profile) : null;
  }

  private toFilters(profile: {
    gender: string | null;
    seeking: string[];
    ageMin: number;
    ageMax: number;
    sameCountry: boolean;
    country: string | null;
    birthYear: number | null;
  }): NowFilters {
    return {
      gender: profile.gender,
      seeking: profile.seeking,
      ageMin: profile.ageMin,
      ageMax: profile.ageMax,
      sameCountry: profile.sameCountry,
      country: profile.country,
      birthYear: profile.birthYear,
    };
  }

  /**
   * The people on in a city, in good standing and not blocked either way with the viewer, with
   * their filters. Whether they fit is decided by the caller. An availability that has ended
   * is never read, whether or not the job has deleted it.
   */
  async peopleOn(cityId: string, viewerId: string, now: Date): Promise<PersonOn[]> {
    const rows = await this.prisma.swipeAvailability.findMany({
      where: {
        cityId,
        expiresAt: { gt: now },
        hiddenAt: null,
        userId: { not: viewerId },
        user: {
          isActive: true,
          adultVerification: { is: { status: 'APPROVED' } },
          adultSuspensions: {
            none: { liftedAt: null, OR: [{ until: null }, { until: { gt: now } }] },
          },
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipePhotos: { some: { status: 'LIVE', inAlbum: false } },
          swipeProfile: {
            is: {
              termsVersion: SWIPE_TERMS_VERSION,
              nickname: { not: null },
              OR: [{ suspendedAt: null }, { suspendedUntil: { lt: now } }],
            },
          },
        },
      },
      orderBy: { id: 'asc' },
      take: NOW_CITY_READ_MAX,
      select: {
        id: true,
        userId: true,
        intention: true,
        line: true,
        user: {
          select: {
            swipeProfile: true,
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'asc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
    return rows.flatMap((row) => {
      const profile = row.user.swipeProfile;
      if (!profile?.nickname) return [];
      return [
        {
          availabilityId: row.id,
          userId: row.userId,
          intention: row.intention,
          line: row.line,
          nickname: profile.nickname,
          filters: this.toFilters(profile),
          photoId: row.user.swipePhotos[0]?.id ?? null,
        },
      ];
    });
  }

  /** The cards the viewer already answered in this activation. */
  async answeredBy(availabilityId: string): Promise<Set<string>> {
    const rows = await this.prisma.swipeNowChoice.findMany({
      where: { viewerAvailabilityId: availabilityId },
      select: { targetAvailabilityId: true },
    });
    return new Set(rows.map((row) => row.targetAvailabilityId));
  }

  /** The people the viewer already has a match with. */
  async matchedWith(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.swipeMatch.findMany({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
      select: { userAId: true, userBId: true },
    });
    return new Set(rows.map((row) => (row.userAId === userId ? row.userBId : row.userAId)));
  }

  // ---- Jobs --------------------------------------------------------------------------------------

  async deleteEnded(now: Date): Promise<number> {
    const { count } = await this.prisma.swipeAvailability.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return count;
  }

  /** Nulls the start counters that are over 24 hours old: a counter, not a history. */
  async clearOldCounters(before: Date): Promise<number> {
    const { count } = await this.prisma.swipeProfile.updateMany({
      where: { nowCountSince: { lt: before } },
      data: { nowStartedToday: null, nowCountSince: null },
    });
    return count;
  }
}
