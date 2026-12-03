import { Injectable } from '@nestjs/common';
import type {
  Prisma,
  Role,
  SwipeAvailability,
  SwipeProfile,
  SwipeReport,
  SwipeReportReason,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import {
  isForeignKeyError,
  lockAccounts,
  lockPair,
  withDeadlockRetry,
} from '../adult/pair-lock.js';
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
  /** The person's real badge (an approved verification), shown on their card. */
  verified: boolean;
  filters: NowFilters;
}

/** What the lock of the filters found: the filters and the availability that is on. */
export interface LockedOn extends LockedFilters {
  cityId: string;
}

/** Snapshot stored on a SwipeReport created from a Now card. */
export interface NowReportSnapshot {
  availabilityId: string;
  cityId: string;
  intention: NowIntention;
  line: string | null;
  nickname: string;
  startedAt: string;
  expiresAt: string;
}

/** Admin view of a live Now availability. */
export interface AdminNowRow {
  id: string;
  userId: string;
  nickname: string;
  cityId: string;
  cityName: string;
  countryCode: string;
  intention: NowIntention;
  line: string | null;
  startedAt: Date;
  expiresAt: Date;
  reviewedAt: Date | null;
}

export type RecordChoiceResult =
  | { status: 'gone' }
  | { status: 'limit' }
  | { status: 'recorded'; newlyCreated: boolean; mutual: boolean };

/** Now's tables. The rule of the filters' lock is the service's; this takes the locks and reads. */
@Injectable()
export class SwipeNowRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flash: SwipeFlashRepository,
  ) {}

  // ---- The lock of the filters ----------------------------------------------------

  /**
   * Takes the locks of a change of the person's filters in the standard lock order, with the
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
    return { cityId: on.cityId, user, profile };
  }

  /** Deletes choices pointing to or from `availabilityId` in deterministic order to avoid cascade deadlocks. */
  private async deleteChoicesForAvailability(db: Db, availabilityId: string): Promise<void> {
    await db.$executeRaw`DELETE FROM swipe_now_choices
      WHERE (viewer_availability_id, target_availability_id) IN (
        SELECT viewer_availability_id, target_availability_id
        FROM swipe_now_choices
        WHERE viewer_availability_id = ${availabilityId}::uuid
           OR target_availability_id = ${availabilityId}::uuid
        ORDER BY viewer_availability_id ASC, target_availability_id ASC
        FOR UPDATE
      )`;
  }

  /** Ends the availability that is on; one the team hid is left as it is. */
  async endMine(db: Db, userId: string): Promise<void> {
    const existing = await db.swipeAvailability.findFirst({
      where: { userId, hiddenAt: null },
      select: { id: true },
    });
    if (!existing) return;
    await this.deleteChoicesForAvailability(db, existing.id);
    await db.swipeAvailability.deleteMany({ where: { id: existing.id, hiddenAt: null } });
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
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await guard(tx);
        return tx.swipeProfile.update({ where: { userId }, data });
      }),
    );
  }

  // ---- Start and stop ----------------------------------------------------------------------------

  /**
   * Starts Now in one transaction: the account row, then the profile row, then the
   * checks again with the time of the lock, the stale row deleted, the day's count and the insert.
   * The account row is only read (`FOR KEY SHARE`): a start never writes it.
   */
  async start<R>(
    input: NewAvailability,
    perDay: number,
    judge: (state: AuthorState, now: Date) => R | null,
  ): Promise<StartResult<R>> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const account = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM users WHERE id = ${input.userId}::uuid FOR KEY SHARE`;
        if (account.length === 0) return { gone: true as const };
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${input.userId}::uuid FOR UPDATE`;
        const now = new Date();
        const state = await this.flash.authorStateWith(tx, input.userId, now);
        const refusal = judge(state, now);
        if (refusal !== null) return { refusal };
        const stale = await tx.swipeAvailability.findMany({
          where: { userId: input.userId, expiresAt: { lte: now } },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        for (const row of stale) await this.deleteChoicesForAvailability(tx, row.id);
        if (stale.length > 0) {
          await tx.swipeAvailability.deleteMany({
            where: { id: { in: stale.map((row) => row.id) }, expiresAt: { lte: now } },
          });
        }
        const existing = await tx.swipeAvailability.findUnique({ where: { userId: input.userId } });
        if (existing) return { blocked: existing.hiddenAt ? ('HIDDEN' as const) : ('ON' as const) };
        const today = startsToday(
          state.profile?.nowStartedToday ?? null,
          state.profile?.nowCountSince ?? null,
          now,
        );
        if (today.count >= perDay) return { limit: true as const };
        // Raw on purpose: the ORM would also write `updated_at`, and a profile nobody edits would
        // keep, for good, a time that says when Now was last used.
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
      }),
    );
  }

  /**
   * Stops Now: the row goes, unless the team hid it: then only the line is blanked. Each statement
   * decides on the row as it stands when it runs (a row the job deleted or the team hid in
   * between is judged again). Deletes choices in deterministic order and retries on deadlocks
   * so concurrent stops never throw.
   */
  async stop(userId: string): Promise<void> {
    await withDeadlockRetry(async () => {
      const existing = await this.prisma.swipeAvailability.findFirst({
        where: { userId, hiddenAt: null },
        select: { id: true },
      });
      if (existing) {
        await this.deleteChoicesForAvailability(this.prisma, existing.id);
        await this.prisma.swipeAvailability.deleteMany({
          where: { id: existing.id, hiddenAt: null },
        });
      }
      await this.prisma.swipeAvailability.updateMany({
        where: { userId, hiddenAt: { not: null } },
        data: { line: null },
      });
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

  /** Every city on the team's list: all of them are open. */
  async cities() {
    return this.prisma.swipeNowCity.findMany({
      orderBy: [{ countryCode: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, countryCode: true },
    });
  }

  async cityExists(id: string): Promise<boolean> {
    return (await this.prisma.swipeNowCity.count({ where: { id } })) > 0;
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
          adultSuspensions: { none: activeWhere(now) },
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipePersonVotesMade: { none: { ownerId: viewerId, reportedAt: { not: null } } },
          swipePersonVotesGot: { none: { voterId: viewerId, reportedAt: { not: null } } },
          swipePhotos: { some: { status: 'LIVE', inAlbum: false } },
          // The open MINOR report that also stops them starting or reading the list.
          swipeReportsGot: { none: minorOpenWhere(now) },
          swipeProfile: {
            is: {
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
            adultVerification: { select: { status: true } },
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
          verified: row.user.adultVerification?.status === 'APPROVED',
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

  /** Finds one live, unhidden card target eligible for `viewerId`, or null when unavailable. */
  async findCardTarget(
    availabilityId: string,
    viewerId: string,
    cityId: string,
    now: Date,
  ): Promise<(PersonOn & { startedAt: Date; expiresAt: Date }) | null> {
    const row = await this.prisma.swipeAvailability.findFirst({
      where: {
        id: availabilityId,
        cityId,
        expiresAt: { gt: now },
        hiddenAt: null,
        userId: { not: viewerId },
        user: {
          isActive: true,
          adultSuspensions: { none: activeWhere(now) },
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipePersonVotesMade: { none: { ownerId: viewerId, reportedAt: { not: null } } },
          swipePersonVotesGot: { none: { voterId: viewerId, reportedAt: { not: null } } },
          swipePhotos: { some: { status: 'LIVE', inAlbum: false } },
          swipeReportsGot: { none: minorOpenWhere(now) },
          swipeProfile: {
            is: {
              nickname: { not: null },
              ...notSuspended(now),
            },
          },
        },
      },
      select: {
        id: true,
        userId: true,
        intention: true,
        line: true,
        startedAt: true,
        expiresAt: true,
        user: {
          select: {
            adultVerification: { select: { status: true } },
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
    const profile = row?.user.swipeProfile;
    if (!row || !profile?.nickname) return null;
    return {
      availabilityId: row.id,
      userId: row.userId,
      intention: row.intention,
      line: row.line,
      startedAt: row.startedAt,
      expiresAt: row.expiresAt,
      nickname: profile.nickname,
      verified: row.user.adultVerification?.status === 'APPROVED',
      filters: this.toFilters(profile),
    };
  }

  /**
   * Records a viewer's interest or pass atomically under a row lock on the viewer's availability
   * (preventing concurrent calls from exceeding the choice cap), requires both availabilities to
   * remain live and unhidden, and reads the reciprocal interest after committing so at least one
   * of two simultaneous interested callers always sees the other.
   */
  async recordChoice(
    viewerAvailabilityId: string,
    targetAvailabilityId: string,
    interested: boolean,
    maxChoices: number,
    now: Date,
  ): Promise<RecordChoiceResult> {
    type WriteOutcome =
      | { status: 'gone' }
      | { status: 'limit' }
      | { status: 'recorded'; newlyCreated: boolean; storedInterested: boolean };

    let outcome: WriteOutcome;
    try {
      outcome = await withDeadlockRetry(() =>
        this.prisma.$transaction(async (tx): Promise<WriteOutcome> => {
          const lockedViewer = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM swipe_availabilities
            WHERE id = ${viewerAvailabilityId}::uuid
              AND expires_at > ${now}::timestamptz
              AND hidden_at IS NULL
            FOR NO KEY UPDATE
          `;
          if (lockedViewer.length === 0) return { status: 'gone' };

          const existing = await tx.swipeNowChoice.findUnique({
            where: {
              viewerAvailabilityId_targetAvailabilityId: {
                viewerAvailabilityId,
                targetAvailabilityId,
              },
            },
            select: { interested: true },
          });
          if (existing) {
            return {
              status: 'recorded',
              newlyCreated: false,
              storedInterested: existing.interested,
            };
          }

          const count = await tx.swipeNowChoice.count({
            where: { viewerAvailabilityId },
          });
          if (count >= maxChoices) return { status: 'limit' };

          const inserted = await tx.$queryRaw<{ viewer_availability_id: string }[]>`
            INSERT INTO swipe_now_choices (viewer_availability_id, target_availability_id, interested, created_at)
            SELECT ${viewerAvailabilityId}::uuid, ${targetAvailabilityId}::uuid, ${interested}, ${now}::timestamptz
            WHERE EXISTS (
              SELECT 1 FROM swipe_availabilities
              WHERE id = ${targetAvailabilityId}::uuid
                AND expires_at > ${now}::timestamptz
                AND hidden_at IS NULL
            )
            ON CONFLICT (viewer_availability_id, target_availability_id) DO NOTHING
            RETURNING viewer_availability_id
          `;

          if (inserted.length === 0) {
            const check = await tx.swipeNowChoice.findUnique({
              where: {
                viewerAvailabilityId_targetAvailabilityId: {
                  viewerAvailabilityId,
                  targetAvailabilityId,
                },
              },
              select: { interested: true },
            });
            if (!check) return { status: 'gone' };
            return {
              status: 'recorded',
              newlyCreated: false,
              storedInterested: check.interested,
            };
          }

          return { status: 'recorded', newlyCreated: true, storedInterested: interested };
        }),
      );
    } catch (error) {
      if (isForeignKeyError(error)) return { status: 'gone' };
      throw error;
    }

    if (outcome.status !== 'recorded') return outcome;

    const mutual = outcome.storedInterested
      ? (await this.prisma.swipeNowChoice.count({
          where: {
            viewerAvailabilityId: targetAvailabilityId,
            targetAvailabilityId: viewerAvailabilityId,
            interested: true,
          },
        })) > 0
      : false;

    return { status: 'recorded', newlyCreated: outcome.newlyCreated, mutual };
  }

  /**
   * Reports a Now card in one transaction in strict lock order (pair -> accounts -> reported profile),
   * saving the card snapshot, skipping the card for the reporter, and hiding the availability on MINOR.
   */
  async reportNowAvailability(
    input: {
      reporterId: string;
      reporterAvailabilityId: string;
      reportedId: string;
      targetAvailabilityId: string;
      reason: SwipeReportReason;
      details: string | null;
      nickname: string;
    },
    now: Date,
  ): Promise<{ report: SwipeReport; hid: boolean } | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, input.reporterId, input.reportedId);
      if (!(await lockAccounts(tx, input.reporterId, input.reportedId))) return null;
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${input.reportedId}::uuid FOR UPDATE`;

      const target = await tx.swipeAvailability.findFirst({
        where: { id: input.targetAvailabilityId, userId: input.reportedId, expiresAt: { gt: now } },
      });
      if (!target || target.hiddenAt) return null;

      const snapshot: NowReportSnapshot = {
        availabilityId: target.id,
        cityId: target.cityId,
        intention: target.intention,
        line: target.line,
        nickname: input.nickname,
        startedAt: target.startedAt.toISOString(),
        expiresAt: target.expiresAt.toISOString(),
      };

      const report = await tx.swipeReport.create({
        data: {
          reporterId: input.reporterId,
          reportedId: input.reportedId,
          about: 'NOW',
          reason: input.reason,
          details: input.details,
          nowSnapshot: snapshot as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });

      const mineStillLive = await tx.swipeAvailability.count({
        where: { id: input.reporterAvailabilityId, expiresAt: { gt: now }, hiddenAt: null },
      });
      if (mineStillLive > 0) {
        await tx.swipeNowChoice.upsert({
          where: {
            viewerAvailabilityId_targetAvailabilityId: {
              viewerAvailabilityId: input.reporterAvailabilityId,
              targetAvailabilityId: target.id,
            },
          },
          create: {
            viewerAvailabilityId: input.reporterAvailabilityId,
            targetAvailabilityId: target.id,
            interested: false,
            createdAt: now,
          },
          update: { interested: false },
        });
      }

      let hid = false;
      if (input.reason === 'MINOR') {
        await tx.swipeAvailability.update({
          where: { id: target.id },
          data: { hiddenAt: now },
        });
        hid = true;
      }

      return { report, hid };
    });
  }

  // ---- Admin live list and moderation ------------------------------------------------------------

  async listLiveAdmin(now: Date): Promise<AdminNowRow[]> {
    const [rows, cities] = await Promise.all([
      this.prisma.swipeAvailability.findMany({
        where: { expiresAt: { gt: now }, hiddenAt: null },
        orderBy: [{ reviewedAt: { sort: 'asc', nulls: 'first' } }, { startedAt: 'desc' }],
        take: 200,
        select: {
          id: true,
          userId: true,
          cityId: true,
          intention: true,
          line: true,
          startedAt: true,
          expiresAt: true,
          reviewedAt: true,
          user: { select: { swipeProfile: { select: { nickname: true } } } },
        },
      }),
      this.prisma.swipeNowCity.findMany({ select: { id: true, name: true, countryCode: true } }),
    ]);
    const cityMap = new Map(cities.map((c) => [c.id, c]));
    return rows.map((row) => {
      const city = cityMap.get(row.cityId);
      return {
        id: row.id,
        userId: row.userId,
        nickname: row.user.swipeProfile?.nickname ?? '—',
        cityId: row.cityId,
        cityName: city?.name ?? row.cityId,
        countryCode: city?.countryCode ?? row.cityId.slice(0, 2),
        intention: row.intention,
        line: row.line,
        startedAt: row.startedAt,
        expiresAt: row.expiresAt,
        reviewedAt: row.reviewedAt,
      };
    });
  }

  async markReviewedAdmin(id: string, now: Date): Promise<{ id: string; userId: string } | null> {
    const existing = await this.prisma.swipeAvailability.findFirst({
      where: { id, expiresAt: { gt: now }, hiddenAt: null },
      select: { id: true, userId: true },
    });
    if (!existing) return null;
    const { count } = await this.prisma.swipeAvailability.updateMany({
      where: { id: existing.id, expiresAt: { gt: now }, hiddenAt: null },
      data: { reviewedAt: now },
    });
    return count > 0 ? existing : null;
  }

  async endAdmin(
    id: string,
    now: Date,
  ): Promise<{ id: string; userId: string; cityId: string; intention: NowIntention } | null> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const existing = await tx.swipeAvailability.findFirst({
          where: { id, expiresAt: { gt: now }, hiddenAt: null },
          select: { id: true, userId: true, cityId: true, intention: true },
        });
        if (!existing) return null;
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${existing.userId}::uuid FOR KEY SHARE`;
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${existing.userId}::uuid FOR UPDATE`;
        await this.deleteChoicesForAvailability(tx, existing.id);
        const updated = await tx.swipeAvailability.updateMany({
          where: { id: existing.id, hiddenAt: null },
          data: { hiddenAt: now, reviewedAt: now },
        });
        return updated.count > 0 ? existing : null;
      }),
    );
  }

  // ---- Jobs --------------------------------------------------------------------------------------

  async deleteEnded(now: Date): Promise<number> {
    return withDeadlockRetry(async () => {
      const due = await this.prisma.swipeAvailability.findMany({
        where: { expiresAt: { lte: now } },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 200,
      });
      if (due.length === 0) return 0;
      for (const row of due) await this.deleteChoicesForAvailability(this.prisma, row.id);
      const { count } = await this.prisma.swipeAvailability.deleteMany({
        where: { id: { in: due.map((row) => row.id) }, expiresAt: { lte: now } },
      });
      return count;
    });
  }

  /**
   * Deletes the availabilities of people who have lost good standing: an inactive
   * account, no profile or nickname, or a suspension in force, Swipe's or shared. Neither a lost
   * verification nor a new version of the terms ends one. A row the team hid is left alone
   * (it stops a restart until its end).
   */
  async deleteLostStanding(now: Date): Promise<number> {
    return withDeadlockRetry(async () => {
      const where: Prisma.SwipeAvailabilityWhereInput = {
        hiddenAt: null,
        user: {
          OR: [
            { isActive: false },
            { adultSuspensions: { some: activeWhere(now) } },
            { swipeProfile: { is: null } },
            {
              swipeProfile: {
                is: {
                  OR: [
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
      };
      const due = await this.prisma.swipeAvailability.findMany({
        where,
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 200,
      });
      if (due.length === 0) return 0;
      for (const row of due) await this.deleteChoicesForAvailability(this.prisma, row.id);
      const { count } = await this.prisma.swipeAvailability.deleteMany({
        where: { id: { in: due.map((row) => row.id) }, ...where },
      });
      return count;
    });
  }

  /** Nulls the start counters that are over 24 hours old: a counter, not a history. */
  async clearOldCounters(before: Date): Promise<number> {
    // Raw for the same reason as the count: `updated_at` must not say that Now was used.
    return this.prisma.$executeRaw`UPDATE swipe_profiles
      SET now_started_today = NULL, now_count_since = NULL
      WHERE now_count_since < ${before}::timestamptz`;
  }
}
