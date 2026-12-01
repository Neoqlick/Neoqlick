import { Injectable } from '@nestjs/common';
import type {
  Prisma,
  Role,
  SwipeAvailability,
  SwipeProfile,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import {
  SwipeFlashRepository,
  minorOpenWhere,
  type AuthorState,
} from './swipe-flash.repository.js';
import {
  NOW_CITY_READ_MAX,
  startsToday,
  type LockedFilters,
  type NowFilters,
  type NowIntention,
} from './swipe-now.rules.js';
import { notSuspended } from './swipe.repository.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

type Db = PrismaService | Prisma.TransactionClient;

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

/** A person who is on in a city, with what the list needs to judge them (no photo yet). */
export interface PersonOn {
  availabilityId: string;
  userId: string;
  intention: NowIntention;
  line: string | null;
  nickname: string;
  filters: NowFilters;
}

/** What the lock of the filters found: the account's role, filters and the availability that is on. */
export interface LockedOn extends LockedFilters {
  role: Role;
  cityId: string;
}

/** Now's tables. The rule of the filters' lock is the service's; this takes the locks and reads. */
@Injectable()
export class SwipeNowRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flash: SwipeFlashRepository,
  ) {}

  // ---- The lock of the filters (Now rule 10) ----------------------------------------------------

  /**
   * Takes the locks of a change of the person's filters in the one order of 6.2.1.5, with the
   * strength every writer of the account row has: `users` `FOR NO KEY UPDATE` from the first touch
   * (the write that follows needs that strength, so nothing upgrades while it holds the profile),
   * then `swipe_profiles` `FOR UPDATE`, then reads the availability that is on. Null when the
   * person is not on: no account, no profile, none, ended, or hidden by the team.
   */
  async lockOn(tx: Prisma.TransactionClient, userId: string): Promise<LockedOn | null> {
    const account = await tx.$queryRaw<
      { role: Role }[]
    >`SELECT role::text AS role FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    if (account.length === 0) return null;
    const locked = await tx.$queryRaw<
      { user_id: string }[]
    >`SELECT user_id FROM swipe_profiles WHERE user_id = ${userId}::uuid FOR UPDATE`;
    if (locked.length === 0) return null;
    const on = await tx.swipeAvailability.findFirst({
      where: { userId, expiresAt: { gt: new Date() }, hiddenAt: null },
      select: { cityId: true },
    });
    if (!on) return null;
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { gender: true, country: true, birthYear: true },
    });
    const profile = await tx.swipeProfile.findUnique({ where: { userId } });
    return { role: account[0]!.role, cityId: on.cityId, user, profile };
  }

  /** Ends the availability that is on; one the team hid is left as it is. */
  async endMine(db: Db, userId: string): Promise<void> {
    await db.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
  }

  /**
   * The profile's own write. With a `guard` it runs in one transaction after the guard has taken
   * the locks; without one (Now is off) it is the single update it was before Now existed.
   */
  updateProfile(
    userId: string,
    data: Prisma.SwipeProfileUncheckedUpdateInput,
    guard?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<SwipeProfile> {
    if (!guard) return this.prisma.swipeProfile.update({ where: { userId }, data });
    return this.prisma.$transaction(async (tx) => {
      await guard(tx);
      return tx.swipeProfile.update({ where: { userId }, data });
    });
  }

  // ---- Start and stop ----------------------------------------------------------------------------

  /**
   * Starts Now in one transaction (6.2.1.5): the account row, then the profile row, then the
   * checks again with the time of the lock, the stale row deleted, the day's count and the insert.
   * The account row is only read (`FOR KEY SHARE`): a start never writes it.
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
      // Raw on purpose: the ORM would also write `updated_at`, and a profile nobody edits would
      // keep, for good, a time that says when Now was last used (6.2.1.1 rule 3).
      await tx.$executeRaw`UPDATE swipe_profiles
        SET now_started_today = ${today.count + 1},
            now_count_since = ${today.since ?? now}::timestamptz
        WHERE user_id = ${input.userId}::uuid`;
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
   * between is judged again). Today the row has no choices of its own to cascade; B10 must
   * delete them in a fixed order or retry on a deadlock (note in 6.2.1.16).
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

  /** The person's Swipe profile, for the entry gate. */
  profile(userId: string): Promise<SwipeProfile | null> {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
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
   * The people on in a city, in good standing, with no open MINOR report about them and not
   * blocked either way with the viewer, with their filters. Whether they fit is decided by the
   * caller. An availability that has ended is never read, whether or not the job has deleted it.
   * At most `NOW_CITY_READ_MAX` rows, by id; no photo is read here (the caller asks for the cards
   * it keeps) and only the columns of the filters.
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
          adultSuspensions: { none: activeWhere(now) },
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipePhotos: { some: { status: 'LIVE', inAlbum: false } },
          // The open MINOR report that also stops them starting or reading the list (O7).
          swipeReportsGot: { none: minorOpenWhere(now) },
          swipeProfile: {
            is: {
              termsVersion: SWIPE_TERMS_VERSION,
              nickname: { not: null },
              ...notSuspended(now),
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
            swipeProfile: {
              select: {
                nickname: true,
                gender: true,
                seeking: true,
                ageMin: true,
                ageMax: true,
                sameCountry: true,
                country: true,
                birthYear: true,
              },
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
        },
      ];
    });
  }

  /** The first LIVE public photo of each of these people, by owner (a person without one is absent). */
  async photosOf(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.swipePhoto.findMany({
      where: { ownerId: { in: userIds }, status: 'LIVE', inAlbum: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      distinct: ['ownerId'],
      select: { id: true, ownerId: true },
    });
    return new Map(rows.map((row) => [row.ownerId, row.id]));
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

  /**
   * Deletes the availabilities of people who have lost good standing (6.2.1.1 rule 3): an inactive
   * account, terms not accepted or no nickname, no approved verification, or a suspension in
   * force, Swipe's or shared. One statement, so a start that commits after it is not touched. A
   * row the team hid is left alone (it stops a restart until its end).
   */
  async deleteLostStanding(now: Date): Promise<number> {
    const { count } = await this.prisma.swipeAvailability.deleteMany({
      where: {
        hiddenAt: null,
        user: {
          OR: [
            { isActive: false },
            { adultVerification: { is: null } },
            { adultVerification: { is: { status: { not: 'APPROVED' } } } },
            { adultSuspensions: { some: activeWhere(now) } },
            { swipeProfile: { is: null } },
            {
              swipeProfile: {
                is: {
                  OR: [
                    { termsVersion: { not: SWIPE_TERMS_VERSION } },
                    { nickname: null },
                    // Not `NOT: notSuspended`: with no end date that is NULL in SQL, never true.
                    {
                      suspendedAt: { not: null },
                      OR: [{ suspendedUntil: null }, { suspendedUntil: { gt: now } }],
                    },
                  ],
                },
              },
            },
          ],
        },
      },
    });
    return count;
  }

  /** Nulls the start counters that are over 24 hours old: a counter, not a history. */
  async clearOldCounters(before: Date): Promise<number> {
    // Raw for the same reason as the count: `updated_at` must not say that Now was used.
    return this.prisma.$executeRaw`UPDATE swipe_profiles
      SET now_started_today = NULL, now_count_since = NULL
      WHERE now_count_since < ${before}::timestamptz`;
  }
}
