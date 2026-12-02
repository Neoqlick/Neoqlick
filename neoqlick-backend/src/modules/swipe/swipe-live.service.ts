import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import type { AuthUser } from '../../common/types/auth-user.js';
import { iceServersFor, type IceServer } from '../../common/websocket/turn.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeFlashAudience, SwipeReportReason } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { publishingProblem } from './swipe-flash.service.js';
import {
  LIVE_IMMEDIATE_END_REASONS,
  LIVE_MAX_DURATION_MS,
  LIVE_STARTS_PER_DAY,
  LIVE_TICKET_TTL_MS,
} from './swipe-live.rules.js';
import {
  SwipeLiveRepository,
  type LiveRowWithHost,
  type LiveTranscriptLine,
} from './swipe-live.repository.js';
import type { StartLiveInput } from './swipe-live.schemas.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';

const EXPIRE_EVERY_MS = 60_000;
const CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;
const OLD_ENDED_MS = 30 * 24 * 60 * 60 * 1000;

/** Live publishing rules: entered with current terms, active, nickname, not suspended, no open MINOR report. */
const LIVE_PUBLISHING = {
  what: 'start a Live',
  needsPhoto: false,
  noNickname: 'ACCOUNT_INCOMPLETE',
} as const;

export interface LiveCardView {
  id: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  startedAt: string;
  fromMatch: boolean;
  mine: boolean;
  host: {
    nickname: string;
    verified: boolean;
    photoId: string | null;
  };
}

export interface LiveTicketView {
  ticket: string;
  expiresIn: number;
  role: 'host' | 'viewer';
  iceServers: IceServer[];
}

export interface AdminLiveView {
  id: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  peakViewers: number;
  startedAt: string;
  reviewedAt: string | null;
  host: {
    id: string;
    nickname: string;
    email: string;
  };
}

export interface LiveTicketPayload {
  streamId: string;
  hostId: string;
  userId: string;
  role: 'host' | 'viewer';
  nickname: string;
  verified: boolean;
  expiresAt: number;
}

const hashTicket = (token: string): string => createHash('sha256').update(token).digest('hex');

export interface LiveRoomHooks {
  forceEnd: (streamId: string, reason: string) => void;
  handleBlock: (a: string, b: string) => void;
  transcriptOf: (streamId: string) => LiveTranscriptLine[];
  isKicked: (streamId: string, userId: string) => boolean;
}

const toCard = (row: LiveRowWithHost, viewerId: string, fromMatch: boolean): LiveCardView => ({
  id: row.id,
  title: row.title,
  audience: row.audience,
  viewerCount: row.viewerCount,
  startedAt: row.startedAt.toISOString(),
  fromMatch,
  mine: row.hostId === viewerId,
  host: {
    nickname: row.host.swipeProfile?.nickname ?? '—',
    verified: row.host.adultVerification?.status === 'APPROVED',
    photoId: row.host.swipePhotos[0]?.id ?? null,
  },
});

@Injectable()
export class SwipeLiveService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveService.name);
  private readonly tickets = new Map<string, LiveTicketPayload>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly subs: Subscription[] = [];
  private hooks: LiveRoomHooks | null = null;

  constructor(
    private readonly repository: SwipeLiveRepository,
    private readonly flash: SwipeFlashRepository,
    private readonly config: AppConfigService,
    private readonly metrics: SwipeSocialMetricsService,
    private readonly notices: SwipeNoticesService,
    private readonly activity: ActivityService,
    private readonly safety: AdultSafetyService,
    private readonly events: AdultEvents,
  ) {}

  registerRoomHooks(hooks: LiveRoomHooks): void {
    this.hooks = hooks;
  }

  onApplicationBootstrap(): void {
    this.subs.push(
      this.events.suspended.subscribe((userId) => {
        void this.endForSuspendedHost(userId);
      }),
      this.events.blocked.subscribe(({ a, b }) => {
        this.hooks?.handleBlock(a, b);
      }),
    );

    if (this.config.isTest) return;

    this.every(EXPIRE_EVERY_MS, async () => {
      const now = new Date();
      const cutoff = new Date(now.getTime() - LIVE_MAX_DURATION_MS);
      const endedIds = await this.repository.endExpired(cutoff, now);
      for (const id of endedIds) this.closeStreamRoom(id, 'time-limit');
      this.sweepTickets(now.getTime());
    });

    this.every(CLEANUP_EVERY_MS, async () => {
      await this.repository.deleteOldEnded(new Date(Date.now() - OLD_ENDED_MS));
    });
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
    for (const sub of this.subs) sub.unsubscribe();
    this.tickets.clear();
  }

  private every(ms: number, job: () => Promise<void>): void {
    const timer = setInterval(() => {
      job().catch((error: unknown) => this.logger.error(`Live job failed: ${String(error)}`));
    }, ms);
    timer.unref();
    this.timers.push(timer);
  }

  private sweepTickets(nowMs: number): void {
    for (const [key, ticket] of this.tickets) {
      if (ticket.expiresAt <= nowMs) this.tickets.delete(key);
    }
  }

  private revokeTicketsForStream(streamId: string): void {
    for (const [key, ticket] of this.tickets) {
      if (ticket.streamId === streamId) this.tickets.delete(key);
    }
  }

  private closeStreamRoom(streamId: string, reason: string): void {
    this.revokeTicketsForStream(streamId);
    this.hooks?.forceEnd(streamId, reason);
  }

  async isStreamActive(streamId: string): Promise<boolean> {
    const stream = await this.repository.findActiveById(streamId);
    return stream !== null;
  }

  private async endForSuspendedHost(userId: string): Promise<void> {
    try {
      const ids = await this.repository.endActiveForHost(userId, new Date(), 'Account suspended');
      for (const id of ids) this.closeStreamRoom(id, 'suspended');
    } catch (error) {
      this.logger.error(`Failed ending active Live for suspended host: ${String(error)}`);
    }
  }

  // ---- Member REST endpoints ---------------------------------------------------------------------

  async list(user: AuthUser, now = new Date()): Promise<{ items: LiveCardView[] }> {
    assertAllowedProfile(await this.repository.findProfile(user.id), now);
    const { streams, matchHostIds } = await this.repository.listActiveForViewer(user.id, now);
    const cards = streams.map((row) => toCard(row, user.id, matchHostIds.has(row.hostId)));
    // Matches first, then viewer count descending.
    cards.sort((a, b) => {
      if (a.mine !== b.mine) return a.mine ? -1 : 1;
      if (a.fromMatch !== b.fromMatch) return a.fromMatch ? -1 : 1;
      return b.viewerCount - a.viewerCount;
    });
    return { items: cards };
  }

  async getOne(user: AuthUser, id: string, now = new Date()): Promise<LiveCardView> {
    assertAllowedProfile(await this.repository.findProfile(user.id), now);
    const stream = await this.repository.findActiveById(id);
    if (!stream) throw new NotFoundException('Live stream not found');

    const mine = stream.hostId === user.id;
    let fromMatch = false;
    if (!mine) {
      if (await this.repository.isBlockedBetween(user.id, stream.hostId)) {
        throw new NotFoundException('Live stream not found');
      }
      fromMatch = await this.repository.isMatchBetween(user.id, stream.hostId);
      if (stream.audience === 'MATCHES' && !fromMatch) {
        throw new NotFoundException('Live stream not found');
      }
    }
    return toCard(stream, user.id, fromMatch);
  }

  async start(user: AuthUser, input: StartLiveInput, now = new Date()): Promise<LiveCardView> {
    const state = await this.flash.authorState(user.id, now);
    const problem = publishingProblem(state, now, LIVE_PUBLISHING);
    if (problem) throw problem;

    if (sharesContact(input.title)) {
      throw new BadRequestException({
        errors: [
          { path: 'title', message: 'Do not include contact details or links in the title' },
        ],
      });
    }

    const result = await this.repository.createStream(
      { hostId: user.id, title: input.title, audience: input.audience },
      LIVE_STARTS_PER_DAY,
      now,
    );

    if ('active' in result) {
      throw new ConflictException({
        detail: 'You already have an active Live stream',
        code: 'LIVE_ACTIVE',
      });
    }
    if ('limit' in result) {
      throw new HttpException(
        'You have started Live as often as you can today: try again tomorrow',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    void this.metrics.record('live.started', now);
    const loaded = await this.repository.findActiveById(result.stream.id);
    if (!loaded) throw new NotFoundException('Live stream not found');
    return toCard(loaded, user.id, false);
  }

  /** Host ends their own Live stream. Always reachable even if the LIVE switch is OFF. */
  async endByHost(userId: string, id: string, now = new Date()): Promise<void> {
    const ended = await this.repository.endByHost(id, userId, now);
    if (ended) {
      this.closeStreamRoom(id, 'host-ended');
      void this.metrics.record('live.ended', now);
    }
  }

  /** Called by gateway when host disconnects past the grace window or sends `end`. */
  async endFromGateway(streamId: string, hostId: string): Promise<void> {
    await this.endByHost(hostId, streamId, new Date());
  }

  async syncViewerCount(streamId: string, count: number): Promise<void> {
    try {
      await this.repository.updateViewerCount(streamId, count);
    } catch (error) {
      this.logger.warn(`Could not sync Live viewer count: ${String(error)}`);
    }
  }

  /** Issues a single-use 30 s WebSocket ticket + TURN/STUN credentials for a live room. */
  async issueTicket(user: AuthUser, id: string, now = new Date()): Promise<LiveTicketView> {
    const state = await this.flash.authorState(user.id, now);
    if (!state.exists || !state.active) {
      throw new ForbiddenException('Account is not active');
    }
    assertAllowedProfile(state.profile, now);
    if (state.sharedSuspension) {
      throw new ForbiddenException('Your account is suspended');
    }
    const nickname = state.profile?.nickname;
    if (!nickname) throw new ForbiddenException('Profile nickname required');

    const stream = await this.repository.findActiveById(id);
    if (!stream) throw new NotFoundException('Live stream not found');

    const isHost = stream.hostId === user.id;
    if (!isHost) {
      if (this.hooks?.isKicked(stream.id, user.id)) {
        throw new ForbiddenException('You were removed from this Live stream');
      }
      if (await this.repository.isBlockedBetween(user.id, stream.hostId)) {
        throw new NotFoundException('Live stream not found');
      }
      if (stream.audience === 'MATCHES') {
        const matched = await this.repository.isMatchBetween(user.id, stream.hostId);
        if (!matched) throw new NotFoundException('Live stream not found');
      }
    }

    const token = randomBytes(24).toString('base64url');
    this.sweepTickets(now.getTime());
    this.tickets.set(hashTicket(token), {
      streamId: stream.id,
      hostId: stream.hostId,
      userId: user.id,
      role: isHost ? 'host' : 'viewer',
      nickname,
      verified: state.verified,
      expiresAt: now.getTime() + LIVE_TICKET_TTL_MS,
    });

    return {
      ticket: token,
      expiresIn: Math.floor(LIVE_TICKET_TTL_MS / 1000),
      role: isHost ? 'host' : 'viewer',
      iceServers: iceServersFor(this.config.turn, user.id, now.getTime()),
    };
  }

  /** Consumes a ticket once when a WebSocket client sends `{ type: 'auth', ticket }`. */
  redeemTicket(token: string, nowMs = Date.now()): LiveTicketPayload | null {
    const key = hashTicket(token);
    const payload = this.tickets.get(key);
    if (!payload) return null;
    this.tickets.delete(key);
    if (payload.expiresAt <= nowMs) return null;
    return payload;
  }

  /** Shared 3-app block invoked when a host kicks and blocks a viewer from the Live room. */
  async blockViewerFromLive(hostId: string, viewerId: string, nickname: string): Promise<void> {
    try {
      await this.safety.block(hostId, viewerId, 'SWIPE', nickname);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        this.logger.error(`Block from Live failed: ${String(error)}`);
      }
    }
  }

  // ---- Reports -----------------------------------------------------------------------------------

  async reportStream(
    reporterId: string,
    input: { liveId: string; reason: SwipeReportReason; details: string | null },
    now = new Date(),
  ): Promise<{ reportId: string; reportedId: string; nickname: string } | null> {
    const endImmediately = LIVE_IMMEDIATE_END_REASONS.has(input.reason);
    const transcript = this.hooks?.transcriptOf(input.liveId) ?? [];
    const result = await this.repository.reportLiveStream(
      {
        reporterId,
        streamId: input.liveId,
        reason: input.reason,
        details: input.details,
        transcript,
        endImmediately,
      },
      now,
    );
    if (!result) return null;

    void this.metrics.record('live.reported', now);
    if (result.ended) {
      this.closeStreamRoom(input.liveId, 'moderation');
      await this.notices.recordNotice(
        {
          userId: result.hostId,
          kind: 'LIVE_ENDED',
          flashRef: null,
          reason: null,
          ruleText: 'Swipe rules on live broadcasts',
          automatic: true,
          facts:
            'Your Live broadcast was ended automatically as a precaution while the team reviews a report.',
        },
        { now },
      );
    }
    return {
      reportId: result.report.id,
      reportedId: result.hostId,
      nickname: result.hostNickname,
    };
  }

  // ---- Admin moderation --------------------------------------------------------------------------

  async adminListLive(): Promise<{ items: AdminLiveView[] }> {
    const rows = await this.repository.listLiveAdmin();
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        audience: row.audience,
        viewerCount: row.viewerCount,
        peakViewers: row.peakViewers,
        startedAt: row.startedAt.toISOString(),
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
        host: {
          id: row.host.id,
          nickname: row.host.swipeProfile?.nickname ?? '—',
          email: row.host.email,
        },
      })),
    };
  }

  async adminMarkReviewed(actor: AuthUser, id: string, now = new Date()): Promise<void> {
    const updated = await this.repository.markReviewedAdmin(id, now);
    if (!updated) throw new NotFoundException('Live stream not found');
    await this.activity.record(actor, {
      action: 'swipe.live_reviewed',
      targetId: updated.id,
      targetLabel: updated.id,
      details: { hostId: updated.hostId },
    });
  }

  async adminEnd(
    actor: AuthUser,
    id: string,
    reason: string | undefined,
    now = new Date(),
  ): Promise<void> {
    const ended = await this.repository.endAdmin(id, reason, now);
    if (!ended) throw new NotFoundException('Live stream not found');
    this.closeStreamRoom(ended.id, 'moderation');
    await this.notices.recordNotice(
      {
        userId: ended.hostId,
        kind: 'LIVE_ENDED',
        flashRef: null,
        reason: reason ?? 'Ended by moderation review',
        ruleText: 'Swipe rules on live broadcasts',
        automatic: false,
        facts: reason
          ? `Your Live broadcast was ended by the team: ${reason}.`
          : 'Your Live broadcast was ended by the team after review.',
      },
      { now },
    );
    await this.activity.record(actor, {
      action: 'swipe.live_ended',
      targetId: ended.id,
      targetLabel: ended.id,
      details: { hostId: ended.hostId, title: ended.title, reason: reason ?? null },
    });
  }
}
