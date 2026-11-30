import { Injectable } from '@nestjs/common';
import type { AccountGender, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Whether `username` is another account's username, another member's Cruising nickname, or a
 * nickname someone left since `holdSince` (architecture 5.5). `userId` (or null) is who asks.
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
  /** Set together with `adultConfirmedAt`. */
  birthYear?: number;
}

/** Persistence for the account's shared profile: username, age, gender and country (5.5). */
@Injectable()
export class AccountProfileRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUser(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  taken(username: string, userId: string | null, holdSince: Date): Promise<boolean> {
    return usernameTaken(this.prisma, username, userId, holdSince);
  }

  /**
   * Sets the username and the three apps' nicknames together (a hidden Videochat name stays
   * hidden), recording the Cruising name that was left so it stays theirs for 14 days.
   */
  setUsername(userId: string, username: string, now: Date): Promise<User> {
    return this.prisma.$transaction(async (tx) => {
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
        if (cruising.nickname) {
          await tx.cruisingNicknameChange.create({
            data: { userId, oldNickname: cruising.nickname, changedAt: now },
          });
        }
      }
      return user;
    });
  }

  /** Gender, country and the corrected year on the account and on the app profiles that exist. */
  updateShared(userId: string, changes: SharedChanges, now: Date): Promise<User> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data: {
          ...(changes.gender !== undefined ? { gender: changes.gender } : {}),
          ...(changes.country !== undefined ? { country: changes.country } : {}),
          ...(changes.birthYear !== undefined
            ? { birthYear: changes.birthYear, adultConfirmedAt: now }
            : {}),
        },
      });
      if (changes.gender !== undefined) {
        // The same three values in each app's own enum.
        await tx.videochatProfile.updateMany({
          where: { userId },
          data: { gender: changes.gender },
        });
        await tx.swipeProfile.updateMany({ where: { userId }, data: { gender: changes.gender } });
      }
      if (changes.country !== undefined) {
        const data = { country: changes.country };
        await tx.videochatProfile.updateMany({ where: { userId }, data });
        await tx.swipeProfile.updateMany({ where: { userId }, data });
        await tx.cruisingProfile.updateMany({ where: { userId }, data });
      }
      if (changes.birthYear !== undefined) {
        const data = { birthYear: changes.birthYear };
        await tx.swipeProfile.updateMany({ where: { userId }, data });
        await tx.cruisingProfile.updateMany({ where: { userId }, data });
      }
      return user;
    });
  }
}
