import { Injectable } from '@nestjs/common';
import type { AccountGender, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import { ProfileLocks } from './profile-lock.js';

/** Names an account holds at once after changing its username. */
const MAX_NAME_HOLDS = 5;

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Whether `username` is another account's username, another member's Cruising nickname, or a
 * nickname someone left since `holdSince`. `userId` (or null) is who asks.
 */
export async function usernameTaken(
  db: Db,
  username: string,
  userId: string | null,
  holdSince: Date,
): Promise<boolean> {
  const [owner, nickname, held] = await Promise.all([
    db.user.findUnique({ where: { username }, select: { id: true } }),
    db.cruisingProfile.findUnique({ where: { nickname: username }, select: { userId: true } }),
    db.cruisingNicknameChange.findFirst({
      where: { oldNickname: username, changedAt: { gte: holdSince } },
      orderBy: { changedAt: 'desc' },
      select: { userId: true },
    }),
  ]);
  return (
    (!!owner && owner.id !== userId) ||
    (!!nickname && nickname.userId !== userId) ||
    (!!held && held.userId !== userId)
  );
}

export interface SharedChanges {
  gender?: AccountGender | null;
  country?: string | null;
  /** Set together with `adultConfirmedAt` unless `byTeam` is set (the team's correction). */
  birthYear?: number;
  /**
   * The team's correction of an age: the year is written without confirming adulthood, and the
   * lock of the filters lets it through (ending what it makes stale) instead of refusing it.
   */
  byTeam?: boolean;
}

/** Writes the username and the three apps' nicknames; holds the names that were left. */
async function applyUsername(
  tx: Prisma.TransactionClient,
  userId: string,
  username: string,
  now: Date,
): Promise<User> {
  const before = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { username: true },
  });
  const user = await tx.user.update({ where: { id: userId }, data: { username } });
  await tx.videochatProfile.updateMany({
    where: { userId, nickname: { not: null } },
    data: { nickname: username },
  });
  await tx.swipeProfile.updateMany({ where: { userId }, data: { nickname: username } });
  const cruising = await tx.cruisingProfile.findUnique({
    where: { userId },
    select: { nickname: true },
  });
  if (cruising && cruising.nickname !== username) {
    await tx.cruisingProfile.update({ where: { userId }, data: { nickname: username } });
  }
  // The names left stay theirs for 14 days (also without a Cruising profile): the old username
  // and the old Cruising name, once each.
  const left = new Set([before.username, cruising?.nickname].filter((name) => !!name));
  left.delete(username);
  for (const oldNickname of left) {
    await tx.cruisingNicknameChange.create({
      data: { userId, oldNickname: oldNickname as string, changedAt: now },
    });
  }
  // Only the latest few holds stay, so renaming again and again can't squat names.
  const older = await tx.cruisingNicknameChange.findMany({
    where: { userId },
    orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
    skip: MAX_NAME_HOLDS,
    select: { id: true },
  });
  if (older.length > 0) {
    await tx.cruisingNicknameChange.deleteMany({
      where: { id: { in: older.map((row) => row.id) } },
    });
  }
  return user;
}

async function applyShared(
  tx: Prisma.TransactionClient,
  userId: string,
  changes: SharedChanges,
  now: Date,
  locks: ProfileLocks,
): Promise<User> {
  // Before anything is written: a change of a filter while Now is on is refused.
  await locks.assertUnlocked(tx, userId, changes);
  const user = await tx.user.update({
    where: { id: userId },
    data: {
      ...(changes.gender !== undefined ? { gender: changes.gender } : {}),
      ...(changes.country !== undefined ? { country: changes.country } : {}),
      ...(changes.birthYear !== undefined ? { birthYear: changes.birthYear } : {}),
      ...(changes.birthYear !== undefined && changes.byTeam !== true
        ? { adultConfirmedAt: now }
        : {}),
    },
  });
  if (changes.gender !== undefined) {
    // The same three values in each app's own enum.
    await tx.videochatProfile.updateMany({ where: { userId }, data: { gender: changes.gender } });
    await tx.swipeProfile.updateMany({ where: { userId }, data: { gender: changes.gender } });
  }
  if (changes.country !== undefined) {
    const data = { country: changes.country };
    // Without a country "only my country" would never match: switch it off.
    const off = changes.country === null;
    await tx.videochatProfile.updateMany({
      where: { userId },
      data: off ? { ...data, sameCountryOnly: false } : data,
    });
    await tx.swipeProfile.updateMany({
      where: { userId },
      data: off ? { ...data, sameCountry: false } : data,
    });
    await tx.cruisingProfile.updateMany({ where: { userId }, data });
  }
  if (changes.birthYear !== undefined) {
    const data = { birthYear: changes.birthYear };
    await tx.swipeProfile.updateMany({ where: { userId }, data });
    await tx.cruisingProfile.updateMany({ where: { userId }, data });
  }
  return user;
}

/** Persistence for the account's shared profile: username, age, gender and country. */
@Injectable()
export class AccountProfileRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locks: ProfileLocks,
  ) {}

  findUser(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  taken(username: string, userId: string | null, holdSince: Date): Promise<boolean> {
    return usernameTaken(this.prisma, username, userId, holdSince);
  }

  /** Sets the username and the three apps' nicknames together (a hidden Videochat name stays hidden). */
  setUsername(userId: string, username: string, now: Date): Promise<User> {
    return this.prisma.$transaction((tx) => applyUsername(tx, userId, username, now));
  }

  /** Gender, country and the corrected year on the account and on the app profiles that exist. */
  updateShared(userId: string, changes: SharedChanges, now: Date): Promise<User> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction((tx) => applyShared(tx, userId, changes, now, this.locks)),
    );
  }

  /** The completion page: the username and the year, both or neither. */
  complete(
    userId: string,
    changes: { username?: string; birthYear?: number },
    now: Date,
  ): Promise<User> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        let user: User | null = null;
        if (changes.username !== undefined)
          user = await applyUsername(tx, userId, changes.username, now);
        if (changes.birthYear !== undefined) {
          user = await applyShared(tx, userId, { birthYear: changes.birthYear }, now, this.locks);
        }
        return user ?? tx.user.findUniqueOrThrow({ where: { id: userId } });
      }),
    );
  }
}
