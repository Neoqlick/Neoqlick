import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { lockPair } from '../adult/pair-lock.js';
import { blockedBetween } from './cruising.repository.js';

/** What names a member in a list of winks or visitors. */
const personSelect = {
  cruisingProfile: {
    select: { nickname: true, suspendedAt: true, suspendedUntil: true, termsVersion: true },
  },
} as const;

/**
 * Cruising's data: winks and profile visits (the notification centre is shared, in
 * `modules/notifications`).
 */
@Injectable()
export class CruisingNotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The spots notifications point at, to name and link them. */
  spotsByIds(ids: string[]) {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.cruisingSpot.findMany({
      where: { id: { in: ids } },
      select: { id: true, slug: true, name: true, status: true },
    });
  }

  // ---- Winks -------------------------------------------------------------------------------------

  async winkedSince(senderId: string, recipientId: string, since: Date): Promise<boolean> {
    return (
      (await this.prisma.cruisingWink.count({
        where: { senderId, recipientId, createdAt: { gt: since } },
      })) > 0
    );
  }

  /** Records a wink; null when one blocked the other (under the pair's lock). */
  createWink(senderId: string, recipientId: string, now: Date) {
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, senderId, recipientId);
      if (await blockedBetween(tx, senderId, recipientId)) return null;
      return tx.cruisingWink.create({ data: { senderId, recipientId, createdAt: now } });
    });
  }

  /**
   * The latest wink from each member who winked at a member since `since`, newest first, not from
   * `excludeIds`: one row per sender, so a sender who winks a lot never crowds out the others.
   */
  async winksReceived(recipientId: string, since: Date, excludeIds: string[], take: number) {
    // DISTINCT ON in the database: Prisma's `distinct` reads every row and cuts in memory.
    const latest = await this.prisma.$queryRaw<{ senderId: string; createdAt: Date }[]>`
      SELECT latest.sender_id AS "senderId", latest.created_at AS "createdAt"
      FROM (
        SELECT DISTINCT ON (wink.sender_id) wink.sender_id, wink.created_at
        FROM cruising_winks AS wink
        WHERE wink.recipient_id = ${recipientId}::uuid AND wink.created_at > ${since}
          AND NOT (wink.sender_id = ANY(${excludeIds}::uuid[]))
        ORDER BY wink.sender_id, wink.created_at DESC
      ) AS latest
      ORDER BY latest.created_at DESC, latest.sender_id ASC
      LIMIT ${take}`;
    const senders = await this.prisma.user.findMany({
      where: { id: { in: latest.map((row) => row.senderId) } },
      select: { id: true, ...personSelect },
    });
    const byId = new Map(senders.map((sender) => [sender.id, sender]));
    return latest.flatMap((row) => {
      const sender = byId.get(row.senderId);
      return sender ? [{ ...row, sender }] : [];
    });
  }

  /** Which of `recipientIds` the member winked at since `since`. */
  async winkedAt(senderId: string, recipientIds: string[], since: Date): Promise<Set<string>> {
    if (recipientIds.length === 0) return new Set();
    const rows = await this.prisma.cruisingWink.findMany({
      where: { senderId, recipientId: { in: recipientIds }, createdAt: { gt: since } },
      select: { recipientId: true },
    });
    return new Set(rows.map((row) => row.recipientId));
  }

  async deleteWinksBefore(before: Date): Promise<number> {
    return (await this.prisma.cruisingWink.deleteMany({ where: { createdAt: { lt: before } } }))
      .count;
  }

  // ---- Profile visits ----------------------------------------------------------------------------

  setShowVisits(userId: string, showVisits: boolean) {
    return this.prisma.cruisingProfile.update({ where: { userId }, data: { showVisits } });
  }

  /** Records a visit on `day`; returns whether it is the first of that viewer and profile that day. */
  async recordView(viewerId: string, viewedId: string, day: Date, now: Date): Promise<boolean> {
    const existing = await this.prisma.cruisingProfileView.updateMany({
      where: { viewerId, viewedId, day },
      data: { seenAt: now },
    });
    if (existing.count > 0) return false;
    const created = await this.prisma.cruisingProfileView.createMany({
      data: [{ viewerId, viewedId, day, seenAt: now }],
      skipDuplicates: true,
    });
    return created.count > 0;
  }

  /** Who opened a member's profile since `since`, newest first, not `excludeIds`. */
  visitors(viewedId: string, since: Date, excludeIds: string[], take: number) {
    return this.prisma.cruisingProfileView.findMany({
      where: { viewedId, seenAt: { gt: since }, viewerId: { notIn: excludeIds } },
      orderBy: { seenAt: 'desc' },
      take,
      select: { viewerId: true, seenAt: true, viewer: { select: personSelect } },
    });
  }

  /** Every visit a member made or received (turning visits off). */
  deleteViewsOf(userId: string) {
    return this.prisma.cruisingProfileView.deleteMany({
      where: { OR: [{ viewerId: userId }, { viewedId: userId }] },
    });
  }

  async deleteViewsBefore(day: Date): Promise<number> {
    return (await this.prisma.cruisingProfileView.deleteMany({ where: { day: { lt: day } } }))
      .count;
  }
}
