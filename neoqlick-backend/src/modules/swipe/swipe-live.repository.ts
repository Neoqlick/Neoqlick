import { Injectable } from '@nestjs/common';
import type {
  Prisma,
  SwipeFlashAudience,
  SwipeLiveStream,
  SwipeReport,
  SwipeReportReason,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts, lockPair, withDeadlockRetry } from '../adult/pair-lock.js';
import { minorOpenWhere } from './swipe-flash.repository.js';
import { LIVE_LIST_MAX } from './swipe-live.rules.js';
import { notSuspended } from './swipe.repository.js';

export interface LiveTranscriptLine {
  from: string;
  text: string;
  at: string;
}

export interface LiveReportSnapshot {
  streamId: string;
  title: string;
  audience: SwipeFlashAudience;
  hostNickname: string;
  startedAt: string;
  transcript: LiveTranscriptLine[];
}

export interface LiveRowWithHost {
  id: string;
  hostId: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  peakViewers: number;
  startedAt: Date;
  reviewedAt: Date | null;
  host: {
    id: string;
    email: string;
    swipeProfile: { nickname: string | null } | null;
    adultVerification: { status: string } | null;
    swipePhotos: { id: string }[];
  };
}

@Injectable()
export class SwipeLiveRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(userId: string) {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
  }

  /** Creates a new LIVE stream if the host does not already have one active and is under the daily cap. */
  async createStream(
    input: { hostId: string; title: string; audience: SwipeFlashAudience },
    dailyCap: number,
    now: Date,
  ): Promise<{ stream: SwipeLiveStream } | { active: true } | { limit: true }> {
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${input.hostId}::uuid FOR KEY SHARE`;
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${input.hostId}::uuid FOR UPDATE`;

        const activeCount = await tx.swipeLiveStream.count({
          where: { hostId: input.hostId, status: 'LIVE' },
        });
        if (activeCount > 0) return { active: true as const };

        const startedToday = await tx.swipeLiveStream.count({
          where: { hostId: input.hostId, startedAt: { gte: dayAgo } },
        });
        if (startedToday >= dailyCap) return { limit: true as const };

        const stream = await tx.swipeLiveStream.create({
          data: {
            hostId: input.hostId,
            title: input.title,
            audience: input.audience,
            status: 'LIVE',
            startedAt: now,
          },
        });
        return { stream };
      }),
    );
  }

  findActiveById(id: string): Promise<LiveRowWithHost | null> {
    return this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE' },
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
  }

  /** Lists currently active streams whose hosts are in good standing and not blocked by/blocking `viewerId`. */
  async listActiveForViewer(
    viewerId: string,
    now: Date,
  ): Promise<{
    streams: LiveRowWithHost[];
    matchHostIds: Set<string>;
  }> {
    const [blocks, matches] = await Promise.all([
      this.prisma.swipeBlock.findMany({
        where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
        select: { blockerId: true, blockedId: true },
      }),
      this.prisma.swipeMatch.findMany({
        where: { OR: [{ userAId: viewerId }, { userBId: viewerId }] },
        select: { userAId: true, userBId: true },
      }),
    ]);

    const blockedIds = new Set<string>();
    for (const row of blocks) {
      blockedIds.add(row.blockerId === viewerId ? row.blockedId : row.blockerId);
    }
    const matchHostIds = new Set<string>();
    for (const row of matches) {
      matchHostIds.add(row.userAId === viewerId ? row.userBId : row.userAId);
    }

    const streams = await this.prisma.swipeLiveStream.findMany({
      where: {
        status: 'LIVE',
        ...(blockedIds.size > 0 ? { hostId: { notIn: [...blockedIds] } } : {}),
        host: {
          isActive: true,
          adultSuspensions: { none: activeWhere(now) },
          swipeReportsGot: { none: minorOpenWhere(now) },
          swipeProfile: { is: { nickname: { not: null }, ...notSuspended(now) } },
        },
        OR: [
          { hostId: viewerId },
          { audience: 'DECK' },
          ...(matchHostIds.size > 0
            ? [{ audience: 'MATCHES' as const, hostId: { in: [...matchHostIds] } }]
            : []),
        ],
      },
      orderBy: [{ viewerCount: 'desc' }, { startedAt: 'desc' }],
      take: LIVE_LIST_MAX,
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });

    return { streams, matchHostIds };
  }

  async isBlockedBetween(a: string, b: string): Promise<boolean> {
    const count = await this.prisma.swipeBlock.count({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
    });
    return count > 0;
  }

  async isMatchBetween(a: string, b: string): Promise<boolean> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    const match = await this.prisma.swipeMatch.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
      select: { id: true },
    });
    return match !== null;
  }

  async updateViewerCount(streamId: string, count: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE swipe_live_streams
      SET viewer_count = ${count},
          peak_viewers = GREATEST(peak_viewers, ${count})
      WHERE id = ${streamId}::uuid AND status = 'LIVE'
    `;
  }

  async endByHost(streamId: string, hostId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.swipeLiveStream.updateMany({
      where: { id: streamId, hostId, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: now, viewerCount: 0 },
    });
    return count > 0;
  }

  async endActiveForHost(hostId: string, now: Date, reason?: string): Promise<string[]> {
    const active = await this.prisma.swipeLiveStream.findMany({
      where: { hostId, status: 'LIVE' },
      select: { id: true },
    });
    if (active.length === 0) return [];
    const ids = active.map((row) => row.id);
    await this.prisma.swipeLiveStream.updateMany({
      where: { id: { in: ids }, status: 'LIVE' },
      data: {
        status: reason ? 'ENDED_BY_TEAM' : 'ENDED',
        endedAt: now,
        viewerCount: 0,
        ...(reason ? { endReason: reason.slice(0, 300) } : {}),
      },
    });
    return ids;
  }

  async endExpired(cutoff: Date, now: Date): Promise<string[]> {
    const expired = await this.prisma.swipeLiveStream.findMany({
      where: { status: 'LIVE', startedAt: { lte: cutoff } },
      select: { id: true },
      take: 100,
    });
    if (expired.length === 0) return [];
    const ids = expired.map((row) => row.id);
    await this.prisma.swipeLiveStream.updateMany({
      where: { id: { in: ids }, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: now, viewerCount: 0 },
    });
    return ids;
  }

  /** Reports a live stream in strict lock order, capturing metadata + in-memory chat transcript. */
  async reportLiveStream(
    input: {
      reporterId: string;
      streamId: string;
      reason: SwipeReportReason;
      details: string | null;
      transcript: LiveTranscriptLine[];
      endImmediately: boolean;
    },
    now: Date,
  ): Promise<{
    report: SwipeReport;
    hostId: string;
    hostNickname: string;
    ended: boolean;
  } | null> {
    const initial = await this.prisma.swipeLiveStream.findUnique({
      where: { id: input.streamId },
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        status: true,
        startedAt: true,
        host: { select: { swipeProfile: { select: { nickname: true } } } },
      },
    });
    if (!initial || initial.hostId === input.reporterId) return null;

    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await lockPair(tx, input.reporterId, initial.hostId);
        if (!(await lockAccounts(tx, input.reporterId, initial.hostId))) return null;

        const hostNickname = initial.host.swipeProfile?.nickname ?? '—';
        const snapshot: LiveReportSnapshot = {
          streamId: initial.id,
          title: initial.title,
          audience: initial.audience,
          hostNickname,
          startedAt: initial.startedAt.toISOString(),
          transcript: input.transcript,
        };

        const report = await tx.swipeReport.create({
          data: {
            reporterId: input.reporterId,
            reportedId: initial.hostId,
            about: 'LIVE',
            reason: input.reason,
            details: input.details,
            liveSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            createdAt: now,
          },
        });

        let ended = false;
        if (input.endImmediately) {
          const { count } = await tx.swipeLiveStream.updateMany({
            where: { id: initial.id, status: 'LIVE' },
            data: {
              status: 'ENDED_BY_TEAM',
              endedAt: now,
              viewerCount: 0,
              endReason: 'Automatic precaution pending review',
            },
          });
          ended = count > 0;
        }

        return { report, hostId: initial.hostId, hostNickname, ended };
      }),
    );
  }

  // ---- Admin live moderation ---------------------------------------------------------------------

  listLiveAdmin(): Promise<LiveRowWithHost[]> {
    return this.prisma.swipeLiveStream.findMany({
      where: { status: 'LIVE' },
      orderBy: [{ reviewedAt: { sort: 'asc', nulls: 'first' } }, { startedAt: 'desc' }],
      take: 200,
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
  }

  async markReviewedAdmin(id: string, now: Date): Promise<{ id: string; hostId: string } | null> {
    const existing = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE' },
      select: { id: true, hostId: true },
    });
    if (!existing) return null;
    const { count } = await this.prisma.swipeLiveStream.updateMany({
      where: { id: existing.id, status: 'LIVE' },
      data: { reviewedAt: now },
    });
    return count > 0 ? existing : null;
  }

  async endAdmin(
    id: string,
    reason: string | undefined,
    now: Date,
  ): Promise<{ id: string; hostId: string; title: string } | null> {
    const existing = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE' },
      select: { id: true, hostId: true, title: true },
    });
    if (!existing) return null;
    const { count } = await this.prisma.swipeLiveStream.updateMany({
      where: { id: existing.id, status: 'LIVE' },
      data: {
        status: 'ENDED_BY_TEAM',
        endedAt: now,
        viewerCount: 0,
        reviewedAt: now,
        endReason: reason ?? 'Ended by moderation review',
      },
    });
    return count > 0 ? existing : null;
  }

  /** Deletes ended Live metadata rows older than 30 days (reports keep their own snapshot). */
  async deleteOldEnded(before: Date): Promise<number> {
    const { count } = await this.prisma.swipeLiveStream.deleteMany({
      where: { status: { not: 'LIVE' }, endedAt: { lte: before } },
    });
    return count;
  }
}
