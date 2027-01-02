import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import type { AuthUser } from '../../common/types/auth-user.js';
import { iceServersFor, type IceServer } from '../../common/websocket/turn.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeFlashAudience, SwipeReportReason } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AdultEvents, type AdultStandingEvent } from '../adult/adult-events.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { publishingProblem } from './swipe-flash.service.js';
import {
  LIVE_HOST_FIRST_CONNECT_MS,
  LIVE_HOST_GRACE_MS,
  LIVE_MAX_DURATION_MS,
  LIVE_REPORT_WINDOW_MS,
  LIVE_TICKET_TTL_MS,
  LIVE_IMMEDIATE_END_REASONS,
  LIVE_PRACTICE_MAX_MS,
  LIVE_PUBLISHING,
  liveReviewHoldsUntil,
  liveVisibility,
  type LiveAttendance,
} from './swipe-live.rules.js';
import {
  SwipeLiveRepository,
  NO_COUNTS,
  type EndedLive,
  type LiveCounts,
  type LiveRowAny,
  type LiveRowWithHost,
  type LiveTranscriptLine,
} from './swipe-live.repository.js';
import { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import type { StartLiveInput } from './swipe-live.schemas.js';
import type { SfuAccess } from '../../common/sfu/sfu-token.service.js';
import { SFU_SILENCE_MS } from './swipe-live-sfu.rules.js';
import { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import { shareCardState, type ShareFacts } from './swipe-live-share.rules.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import type { LiveAfterReport } from './swipe-emails.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';

const EXPIRE_EVERY_MS = 60_000;
const CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;
const OLD_ENDED_MS = 30 * 24 * 60 * 60 * 1000;

export interface LiveCardView {
  id: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  startedAt: string;
  fromMatch: boolean;
  mine: boolean;
  /** Runs on the SFU: the website joins with the LiveKit token of the ticket (else the mesh). */
  sfu: boolean;
  host: {
    nickname: string;
    verified: boolean;
    photoId: string | null;
  };
  /** The Live can be shared in a chat: a page that reads this shows "Share". */
  share: true;
  /** A practice (nobody else sees it): only the host's own card has it, and `go` takes it away. */
  practice?: true;
  /** Only in the host's own card: the Live is recorded to their archive, and it is happening now. */
  record?: boolean;
  recording?: boolean;
}

/** The Lives list: the cards, and what this API can do for the page. */
export interface LiveListView {
  items: LiveCardView[];
  /** A page that does not read this draws no "Practice" and no card or "Schedule a Live". */
  can: { practice: true; schedule: true; record: boolean };
}

/** What a chat's card says of a shared Live to the person who reads it (the states are in `swipe-live-share.rules.ts`). */
export type ShareCardView =
  | {
      state: 'live';
      live: {
        id: string;
        title: string;
        host: { nickname: string; verified: boolean; photoId: string | null };
      };
    }
  | { state: 'ended'; live: { host: { nickname: string } } }
  | { state: 'unavailable' };

export interface LiveTicketView {
  ticket: string;
  expiresIn: number;
  role: 'host' | 'viewer';
  /** Mesh only: an SFU Live has neither this nor the policy (the SFU has its own TURN). */
  iceServers?: IceServer[];
  /** `relay` whenever TURN is configured (neither side learns the other's IP); `all` only in dev. */
  iceTransportPolicy?: 'relay' | 'all';
  /** A Live on the SFU: where and with what to join it (no `iceServers`: the SFU has its own TURN). */
  livekit?: SfuAccess;
}

export interface AdminLiveView {
  id: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  peakViewers: number;
  startedAt: string;
  reviewedAt: string | null;
  /** Until when a serious report does not end the Live at once. */
  reviewHoldsUntil: string | null;
  /** The nicknames of the people on camera now, by slot. */
  guests: string[];
  host: {
    id: string;
    nickname: string;
    email: string;
  };
}

/** The summary a host reads when their Live ends. `duration` is in whole seconds. */
export interface LiveSummaryView {
  duration: number;
  watchers: number;
  peakViewers: number;
  hearts: number;
  comments: number;
  newMatches: number;
}

export interface LiveTicketPayload {
  streamId: string;
  hostId: string;
  userId: string;
  role: 'host' | 'viewer';
  nickname: string;
  verified: boolean;
  /** The Live runs on the SFU: no mesh signaling, no viewer cap of the room, no WebSocket grace. */
  sfu?: boolean;
  /** An SFU viewer's first admission to this Live (the attendance row was created): a join line. */
  firstJoin?: boolean;
  expiresAt: number;
}

const hashTicket = (token: string): string => createHash('sha256').update(token).digest('hex');

/** What a closed room leaves behind for the reports that come after it. */
export interface ClosedRoomInfo {
  /** What the room still held when it closed (written by whoever closes it). */
  counts?: LiveCounts;
  attendees: ReadonlySet<string>;
  kicked: ReadonlySet<string>;
  transcript: LiveTranscriptLine[];
  /** Who wrote each comment line of `transcript`, by comment id. */
  authors: ReadonlyMap<string, string>;
  /** The moderators when the room closed (a report of a comment is theirs for 30 minutes). */
  moderators: ReadonlySet<string>;
}

/** A room in memory, as the sweep sees it. */
export interface RoomSummary {
  streamId: string;
  hostUserId: string;
  hostConnected: boolean;
  /** When the host's socket last dropped (ms), null if it never did. */
  hostLastDisconnectAt: number | null;
  viewerUserIds: string[];
}

export interface LiveRoomHooks {
  /** The host's practice became a Live: their socket is told (the camera and the room go on). */
  hostLive: (streamId: string) => void;
  /** Closes the room with `ended`; what it held, or null when there was no room. */
  forceEnd: (streamId: string, reason: string) => ClosedRoomInfo | null;
  /** The recording of the Live started or stopped: every socket of protocol 5 or more is told. */
  recordingChanged: (streamId: string, on: boolean) => void;
  /** What the room counted and has not written, taken: its counters go back to zero. */
  takeCounts: (streamId: string) => LiveCounts;
  /** Gives counts back to the room; false when there is no room. */
  returnCounts: (streamId: string, counts: LiveCounts) => boolean;
  handleBlock: (a: string, b: string) => void;
  transcriptOf: (streamId: string) => LiveTranscriptLine[];
  isKicked: (streamId: string, userId: string) => boolean;
  /** Whether the person is a moderator of the room now; null when there is no room. */
  isModerator: (streamId: string, userId: string) => boolean | null;
  /** The author of one of the room's last comment lines (never a question); null when it is not there. */
  commentAuthorOf: (streamId: string, commentId: string) => string | null;
  attendedBy: (streamId: string, userId: string) => boolean;
  /** Viewer sockets connected now, across every room. */
  viewerCount: () => number;
  rooms: () => RoomSummary[];
  /** Closes every viewer socket of these accounts in every room (`ended`, `reason`). */
  dropViewers: (userIds: ReadonlySet<string>, reason: string) => void;
}

/** What ending a Live writes, besides the room closing. */
export interface EndStreamContext {
  /** Only the host's own Live. */
  hostId?: string;
  status?: 'ENDED' | 'ENDED_BY_TEAM';
  endReason?: string;
  reviewed?: boolean;
  now?: Date;
  /** The row was ended already (inside a report's transaction): only the room closes. */
  written?: boolean;
}

interface ClosedStream {
  closedAt: number;
  attendees: ReadonlySet<string>;
  kicked: ReadonlySet<string>;
  transcript: LiveTranscriptLine[];
  authors: ReadonlyMap<string, string>;
  moderators: ReadonlySet<string>;
}

const isEmptyClosed = (entry: ClosedStream): boolean =>
  entry.attendees.size === 0 &&
  entry.kicked.size === 0 &&
  entry.transcript.length === 0 &&
  entry.authors.size === 0 &&
  entry.moderators.size === 0;

const toCard = (row: LiveRowWithHost, viewerId: string, fromMatch: boolean): LiveCardView => ({
  id: row.id,
  title: row.title,
  audience: row.audience,
  viewerCount: row.viewerCount,
  startedAt: row.startedAt.toISOString(),
  fromMatch,
  mine: row.hostId === viewerId,
  sfu: row.sfuRoom != null,
  host: {
    nickname: row.host.swipeProfile?.nickname ?? '—',
    verified: row.host.adultVerification?.status === 'APPROVED',
    photoId: row.host.swipePhotos[0]?.id ?? null,
  },
  share: true,
  ...(row.status === 'PRACTICE' ? { practice: true as const } : {}),
});

const notFound = () => new NotFoundException('Live stream not found');

@Injectable()
export class SwipeLiveService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveService.name);
  private readonly tickets = new Map<string, LiveTicketPayload>();
  /** Lives closed in this process: a late connection never makes a room for them again. */
  private readonly closed = new Map<string, ClosedStream>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly subs: Subscription[] = [];
  private hooks: LiveRoomHooks | null = null;
  /** When this process started: what happened before it is not known (attendance, host presence). */
  private readonly bootAt = Date.now();

  constructor(
    private readonly repository: SwipeLiveRepository,
    private readonly flash: SwipeFlashRepository,
    private readonly config: AppConfigService,
    private readonly metrics: SwipeSocialMetricsService,
    private readonly notices: SwipeNoticesService,
    private readonly activity: ActivityService,
    private readonly safety: AdultSafetyService,
    private readonly events: AdultEvents,
    private readonly sfu: SwipeLiveSfuService,
    private readonly guests: SwipeLiveGuestService,
    private readonly recordings: SwipeLiveRecordingService,
  ) {}

  registerRoomHooks(hooks: LiveRoomHooks): void {
    this.hooks = hooks;
  }

  onApplicationBootstrap(): void {
    // The room is told when the recording starts or stops (a page of protocol 5 or more).
    this.recordings.onChange((streamId, on) => this.hooks?.recordingChanged(streamId, on));
    this.subs.push(
      this.events.standing.subscribe((event) => {
        void this.onStanding(event);
      }),
      this.events.blocked.subscribe(({ a, b }) => {
        this.hooks?.handleBlock(a, b);
        // The turns of guests first: a block with a guest takes somebody off camera or out of the room.
        this.guests
          .onBlock(a, b)
          .catch((error: unknown) => {
            this.logger.error(`Guests after a block failed: ${String(error)}`);
          })
          .finally(() => {
            this.sfu.onBlock(a, b).catch((error: unknown) => {
              this.logger.error(`Removing a blocked person from the SFU failed: ${String(error)}`);
            });
          });
      }),
    );
    // The SFU asks for an end (the host never came, or did not come back) through here.
    // The write is conditional on the phase the clock saw: a host who published meanwhile keeps the
    // Live, and then nothing closes (the room closes only for a Live that really ended).
    this.sfu.registerEnder(async (id, reason, guard) => {
      try {
        const now = new Date();
        const counts = this.hooks?.takeCounts(id) ?? NO_COUNTS;
        let ended: EndedLive | null = null;
        try {
          ended = await this.repository.endLive(id, {
            status: 'ENDED',
            endReason: reason,
            now,
            sfuGuard: guard,
            counts,
          });
        } finally {
          if (ended?.counted !== true) this.keepCounts(id, counts, true);
        }
        if (!ended) return null;
        void this.closeStreamRoom(id, 'host-ended', ended.practice);
        if (!ended.practice) void this.metrics.record('live.ended', now);
        return ended;
      } catch (error) {
        this.logger.error(`Could not end Live ${id}: ${String(error)}`);
        return null;
      }
    });

    if (this.config.isTest) return;

    // Boot: the rooms of the SFU and the Lives on air are made to agree (it also runs every minute).
    this.sfu.reconcile().catch((error: unknown) => {
      this.logger.error(`SFU reconcile at boot failed: ${String(error)}`);
    });
    this.every(EXPIRE_EVERY_MS, () => this.sweep());

    this.every(CLEANUP_EVERY_MS, async () => {
      await this.repository.deleteOldEnded(new Date(Date.now() - OLD_ENDED_MS));
    });
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
    for (const sub of this.subs) sub.unsubscribe();
    this.tickets.clear();
    this.closed.clear();
  }

  private every(ms: number, job: () => Promise<void>): void {
    const timer = setInterval(() => {
      job().catch((error: unknown) => this.logger.error(`Live job failed: ${String(error)}`));
    }, ms);
    timer.unref();
    this.timers.push(timer);
  }

  // ---- Closing rooms -----------------------------------------------------------------------------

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

  private revokeViewerTicketsOfUser(userId: string): void {
    for (const [key, ticket] of this.tickets) {
      if (ticket.userId === userId && ticket.role === 'viewer') this.tickets.delete(key);
    }
  }

  private revokeTicketsOfUser(userId: string): void {
    for (const [key, ticket] of this.tickets) {
      if (ticket.userId === userId) this.tickets.delete(key);
    }
  }

  /**
   * Closes the room (whatever the database says) and remembers what it held for the reports. The
   * returned promise settles when the SFU's room is closed and its seats are free; it never rejects.
   * `practice`: the row was a practice and is gone, so the SFU's room is closed without asking it.
   */
  private closeStreamRoom(streamId: string, reason: string, practice = false): Promise<void> {
    this.revokeTicketsForStream(streamId);
    this.guests.forget(streamId);
    // K11: an SFU Live's room goes with it (a no-op for the mesh). What fails here (the room, its
    // seats) is done again by the minute sweep (K13, K16).
    const closing = this.sfu
      .closeRoom(streamId, practice ? { sfu: true } : undefined)
      .catch((error: unknown) => {
        this.logger.error(`Closing the SFU room of Live ${streamId} failed: ${String(error)}`);
      });
    const info = this.hooks?.forceEnd(streamId, reason) ?? null;
    // What the room still held goes to the row as an increment (a practice has no row to add to).
    if (info?.counts && !practice) this.keepCounts(streamId, info.counts, false);
    const previous = this.closed.get(streamId);
    this.closed.set(streamId, {
      closedAt: previous?.closedAt ?? Date.now(),
      attendees: info?.attendees ?? previous?.attendees ?? new Set(),
      kicked: info?.kicked ?? previous?.kicked ?? new Set(),
      transcript: info?.transcript ?? previous?.transcript ?? [],
      authors: info?.authors ?? previous?.authors ?? new Map(),
      moderators: info?.moderators ?? previous?.moderators ?? new Set(),
    });
    return closing;
  }

  /** Drops what closed rooms kept: the chat and who attended after 30 minutes, the id after 2 hours. */
  private pruneClosed(nowMs: number): void {
    for (const [id, entry] of this.closed) {
      if (nowMs - entry.closedAt > LIVE_MAX_DURATION_MS) this.closed.delete(id);
      else if (nowMs - entry.closedAt > LIVE_REPORT_WINDOW_MS && !isEmptyClosed(entry)) {
        this.closed.set(id, {
          ...entry,
          attendees: new Set(),
          kicked: new Set(),
          transcript: [],
          authors: new Map(),
          moderators: new Set(),
        });
      }
    }
  }

  /**
   * The one way a Live ends (host, room, grace timeout, report, team, suspension, time limit,
   * sweep): writes the row if it is still LIVE and ALWAYS closes the room, whatever the write found
   * or did. Throws what the write throws, after closing: callers that nobody awaits use
   * `endStreamSafely`.
   */
  async endStream(
    id: string,
    reason: string,
    ctx: EndStreamContext = {},
  ): Promise<EndedLive | null> {
    let practice = false;
    // The last increments are taken before the room closes and travel with the end's transaction:
    // two ends cannot both take them, and what the end did not write goes back (see keepCounts).
    const counts = this.hooks?.takeCounts(id) ?? NO_COUNTS;
    let kept = false;
    try {
      if (ctx.written) return null;
      const ended = await this.repository.endLive(id, {
        hostId: ctx.hostId,
        status: ctx.status ?? 'ENDED',
        endReason: ctx.endReason,
        reviewed: ctx.reviewed,
        now: ctx.now ?? new Date(),
        counts,
      });
      practice = ended?.practice === true;
      kept = ended?.counted === true;
      return ended;
    } finally {
      if (!kept && !practice) this.keepCounts(id, counts, true);
      // A deleted practice leaves no row to ask whether it was on the SFU: the write says so.
      void this.closeStreamRoom(id, reason, practice);
    }
  }

  /** `endStream` for the gateway and the timers: logs a failure, never rejects. */
  async endStreamSafely(
    id: string,
    reason: string,
    ctx: EndStreamContext = {},
  ): Promise<EndedLive | null> {
    try {
      const ended = await this.endStream(id, reason, ctx);
      // A practice is never counted.
      if (ended && !ended.practice) void this.metrics.record('live.ended', ctx.now ?? new Date());
      return ended;
    } catch (error) {
      this.logger.error(`Could not end Live ${id}: ${String(error)}`);
      return null;
    }
  }

  /** Called by the gateway when the host sends `end` or stays away past the grace window. */
  endFromGateway(streamId: string, hostId: string): Promise<void> {
    return this.endStreamSafely(streamId, 'host-ended', { hostId }).then(() => undefined);
  }

  wasClosed(streamId: string): boolean {
    return this.closed.has(streamId);
  }

  /** On air, or a practice when the one who asks is its host. */
  async isStreamActive(streamId: string, askerId?: string): Promise<boolean> {
    const stream = await this.repository.findActiveById(streamId, askerId);
    return stream !== null;
  }

  /**
   * After a ticket is redeemed and before the socket joins a room: the Live is on, was not closed
   * meanwhile, the Live is still open and the person (and the host) are still in good standing.
   */
  async admit(payload: LiveTicketPayload, now = new Date()): Promise<'ok' | 'ended' | 'standing'> {
    if (this.closed.has(payload.streamId)) return 'ended';
    // Only the host's own ticket can reach a practice: for anyone else it is not there.
    const asker = payload.role === 'host' ? payload.userId : undefined;
    if (!(await this.isStreamActive(payload.streamId, asker))) return 'ended';
    const [hosts, people] = await Promise.all([
      this.repository.allowedHosts([payload.hostId], now),
      payload.role === 'host'
        ? Promise.resolve(new Set<string>())
        : this.repository.allowedViewers([payload.userId], now),
    ]);
    if (!hosts.has(payload.hostId)) return payload.role === 'host' ? 'standing' : 'ended';
    if (payload.role === 'viewer' && !people.has(payload.userId)) return 'standing';
    if (this.closed.has(payload.streamId)) return 'ended';
    return 'ok';
  }

  /** Whether the row is a practice now (the host's `ready` says so). */
  isPractice(streamId: string): Promise<boolean> {
    return this.repository.isPractice(streamId);
  }

  /** Whether a Live on air has its comments open; `null` when it is not on air. */
  commentsOn(streamId: string): Promise<boolean | null> {
    return this.repository.commentsOnOf(streamId);
  }

  /** Stores the host's toggle (a failure is logged: the room already has the new value). */
  async storeCommentsOn(streamId: string, hostId: string, on: boolean): Promise<void> {
    try {
      await this.repository.setCommentsOn(streamId, hostId, on);
    } catch (error) {
      this.logger.warn(`Could not store Live comments switch: ${String(error)}`);
    }
  }

  // ---- Moderators (the room's memory is the gateway's; these are the rows) -----------------------

  /** The moderators named for a Live on the SFU, read when its room is made (the mesh has none). */
  moderatorsOf(streamId: string, sfu: boolean): Promise<string[]> {
    return sfu ? this.sfu.moderatorsOf(streamId) : Promise.resolve([]);
  }

  /** The naming: true when the row changed (the person was not removed and the Live is on air). */
  nameModerator(streamId: string, userId: string): Promise<boolean> {
    return this.sfu.nameModerator(streamId, userId);
  }

  unnameModerator(streamId: string, userId: string): Promise<void> {
    return this.sfu.unnameModerator(streamId, userId);
  }

  blockedAmong(userId: string, ids: string[]): Promise<Set<string>> {
    return this.repository.blockedAmong(userId, ids);
  }

  // ---- Standing and the sweep ------------------------------------------------------------------

  private async onStanding(event: AdultStandingEvent): Promise<void> {
    // A Cruising-only suspension has nothing to do with a Live.
    if (event.scope === 'CRUISING') return;
    try {
      this.revokeTicketsOfUser(event.userId);
      // Off camera first (the turn closes, the line goes out), then out of every SFU room.
      await this.guests.onStanding(event.userId).catch((error: unknown) => {
        this.logger.error(`Ending the turns of a person out of standing failed: ${String(error)}`);
      });
      // K10: out of every SFU room, in whatever role.
      await this.sfu.removeUser(event.userId).catch((error: unknown) => {
        this.logger.error(
          `Removing a person out of standing from the SFU failed: ${String(error)}`,
        );
      });
      const text =
        event.cause === 'SUSPENDED'
          ? 'Account suspended'
          : event.cause === 'DEACTIVATED'
            ? 'Account deactivated'
            : 'Account deleted';
      const now = new Date();
      // A room the person hosted closes even if its row is gone (a deleted account's Lives cascade).
      for (const room of this.hooks?.rooms() ?? []) {
        if (room.hostUserId === event.userId) void this.closeStreamRoom(room.streamId, 'suspended');
      }
      for (const id of await this.repository.activeIdsOfHost(event.userId)) {
        await this.endStreamSafely(id, 'suspended', {
          status: 'ENDED_BY_TEAM',
          endReason: text,
          now,
        });
      }
    } catch (error) {
      this.logger.error(`Failed ending Lives of an account out of standing: ${String(error)}`);
    } finally {
      this.hooks?.dropViewers(new Set([event.userId]), 'standing');
    }
  }

  /**
   * Makes memory and database agree and keeps everyone on air allowed to be: ends mesh Lives past
   * their time, Lives whose host is out of standing (suspended, deactivated, an open MINOR report),
   * Lives whose host has been away longer than the grace window (also after a restart), closes
   * rooms with no Live behind them and disconnects viewers who are out of standing.
   */
  async sweep(now = new Date()): Promise<void> {
    const nowMs = now.getTime();
    this.sweepTickets(nowMs);
    this.pruneClosed(nowMs);

    const expired = await this.repository.expiredMeshIds(new Date(nowMs - LIVE_MAX_DURATION_MS));
    for (const id of expired) {
      await this.endStreamSafely(id, 'time-limit', { now });
    }

    // A practice nobody left or took live: one write that deletes it, and only what it deleted is closed.
    const practices = await this.repository.deleteExpiredPractices(
      new Date(nowMs - LIVE_PRACTICE_MAX_MS),
    );
    for (const id of practices) await this.closeStreamRoom(id, 'time-limit', true);

    const active = await this.repository.activeStreams();
    const activeIds = new Set(active.map((row) => row.id));
    const rooms = this.hooks?.rooms() ?? [];
    const roomOf = new Map(rooms.map((room) => [room.streamId, room]));

    // A room whose Live is not on air (any more) is a zombie.
    for (const room of rooms) {
      if (!activeIds.has(room.streamId)) void this.closeStreamRoom(room.streamId, 'ended');
    }

    const inStanding = await this.repository.allowedHosts(
      [...new Set(active.map((row) => row.hostId))],
      now,
    );
    for (const row of active) {
      if (!inStanding.has(row.hostId)) {
        await this.endStreamSafely(row.id, 'suspended', {
          status: 'ENDED_BY_TEAM',
          endReason: 'Host out of standing',
          now,
        });
        continue;
      }
      const room = roomOf.get(row.id);
      if (row.sfuRoom) {
        // It follows the media (the reconcile below), not the chat socket, while the SFU answers.
        const gone = Math.max(
          this.bootAt,
          room?.hostLastDisconnectAt ?? 0,
          row.startedAt.getTime(),
        );
        if (
          !room?.hostConnected &&
          this.sfu.silentFor(now) >= SFU_SILENCE_MS &&
          nowMs - gone >= SFU_SILENCE_MS
        ) {
          await this.endStreamSafely(row.id, 'host-left', { endReason: 'host-left', now });
        }
        continue;
      }
      if (room?.hostConnected) continue;
      const away = room?.hostLastDisconnectAt ?? null;
      const since = Math.max(this.bootAt, away ?? 0);
      const endsAt = Math.max(
        since + LIVE_HOST_GRACE_MS,
        away === null ? row.startedAt.getTime() + LIVE_HOST_FIRST_CONNECT_MS : 0,
      );
      if (nowMs >= endsAt) {
        await this.endStreamSafely(row.id, 'host-ended', { hostId: row.hostId, now });
      }
    }

    // Viewers no longer in good standing.
    const viewerIds = [...new Set(rooms.flatMap((room) => room.viewerUserIds))];
    if (viewerIds.length > 0) {
      const inGoodStanding = await this.repository.allowedViewers(viewerIds, now);
      const out = new Set(viewerIds.filter((id) => !inGoodStanding.has(id)));
      if (out.size > 0) this.hooks?.dropViewers(out, 'standing');
    }

    // The SFU's rooms and attendance agree with the rows; the host's 60 s grace is applied here.
    await this.sfu.reconcile(now);
  }

  // ---- Visibility --------------------------------------------------------------------------------

  /**
   * One rule for the list, the card, the ticket and the reports: the host is allowed to be on air,
   * nobody blocked anybody, and the audience is the deck or a match. The host sees their own.
   */
  private async visibleTo(
    viewerId: string,
    stream: { hostId: string; audience: SwipeFlashAudience },
    now: Date,
  ): Promise<{ visible: boolean; fromMatch: boolean }> {
    // The reads stop where the rule has decided (the host's own Live, a host out of standing, a block).
    const own = stream.hostId === viewerId;
    const hostAllowed = own || (await this.repository.hostAllowed(stream.hostId, now));
    const blocked =
      hostAllowed && !own && (await this.repository.isBlockedBetween(viewerId, stream.hostId));
    const matched =
      hostAllowed &&
      !own &&
      !blocked &&
      (await this.repository.isMatchBetween(viewerId, stream.hostId));
    return liveVisibility(viewerId, stream, { hostAllowed, blocked, matched });
  }

  /**
   * The Live each of these hosts has on air that `viewerId` may see, as host id to Live id, for the
   * ring on avatars: the very rule of the list and the card (`liveVisibility`), applied to all the
   * people of one answer with a handful of reads whatever their number (no read per person).
   * A host with no Live, or one the viewer may not see, is absent.
   */
  async liveIdsFor(
    viewerId: string,
    hostIds: readonly string[],
    now = new Date(),
  ): Promise<Map<string, string>> {
    const ids = [...new Set(hostIds)];
    const found = new Map<string, string>();
    if (ids.length === 0) return found;
    const streams = await this.repository.activeOfHosts(ids);
    if (streams.length === 0) return found;
    const liveHosts = streams.map((stream) => stream.hostId);
    const [allowed, blocked, matched] = await Promise.all([
      this.repository.allowedHosts(liveHosts, now),
      this.repository.blockedAmong(viewerId, liveHosts),
      this.repository.matchedAmong(viewerId, liveHosts),
    ]);
    for (const stream of streams) {
      const { visible } = liveVisibility(viewerId, stream, {
        hostAllowed: allowed.has(stream.hostId),
        blocked: blocked.has(stream.hostId),
        matched: matched.has(stream.hostId),
      });
      if (visible) found.set(stream.hostId, stream.id);
    }
    return found;
  }

  /**
   * The cards of the Lives shared in a chat, for the person who reads it now, by Live id; a Live
   * that is not found (its row is gone) is `unavailable`. The rule is the Lives list's
   * (`liveVisibility`) and the room's memory of who was removed, read for all of them with a
   * handful of reads whatever their number: the Lives, the hosts' standing, the blocks, the matches
   * and the durable kicks.
   */
  async shareCards(
    readerId: string,
    liveIds: readonly string[],
    now = new Date(),
  ): Promise<Map<string, ShareCardView>> {
    const ids = [...new Set(liveIds)];
    const cards = new Map<string, ShareCardView>();
    if (ids.length === 0) return cards;
    const streams = await this.repository.findForShare(ids);
    const hostIds = [...new Set(streams.map((stream) => stream.hostId))];
    const [allowed, blocked, matched, kickedOnSfu] = await Promise.all([
      this.repository.allowedHosts(hostIds, now),
      this.repository.blockedAmong(readerId, hostIds),
      this.repository.matchedAmong(readerId, hostIds),
      this.sfu.kickedAmong(
        readerId,
        streams.filter((stream) => stream.sfuRoom).map((stream) => stream.id),
      ),
    ]);
    const byId = new Map(streams.map((stream) => [stream.id, stream]));
    for (const id of ids) {
      const stream = byId.get(id) ?? null;
      const facts: ShareFacts = {
        stream,
        hostAllowed: stream !== null && allowed.has(stream.hostId),
        blocked: stream !== null && blocked.has(stream.hostId),
        matched: stream !== null && matched.has(stream.hostId),
        removed: stream !== null && (this.wasKicked(id, readerId) || kickedOnSfu.has(id)),
      };
      const state = shareCardState(readerId, facts);
      const nickname = stream?.host.swipeProfile?.nickname ?? '—';
      if (!stream || state === 'unavailable') cards.set(id, { state: 'unavailable' });
      else if (state === 'ended') cards.set(id, { state, live: { host: { nickname } } });
      else {
        cards.set(id, {
          state,
          live: {
            id,
            title: stream.title,
            host: {
              nickname,
              verified: stream.host.adultVerification?.status === 'APPROVED',
              photoId: stream.host.swipePhotos[0]?.id ?? null,
            },
          },
        });
      }
    }
    return cards;
  }

  /** Whether this person may share this Live now: its card, for them, is `live`. */
  async mayShare(userId: string, liveId: string, now = new Date()): Promise<boolean> {
    return (await this.shareCards(userId, [liveId], now)).get(liveId)?.state === 'live';
  }

  /**
   * The same for one person, always with the same reads, whether they are live or not and whether
   * there is such a person or not: for the page of a name, whose "no" must not cost more when the
   * person who hides from the viewer is live.
   */
  async liveIdOf(viewerId: string, hostId: string, now = new Date()): Promise<string | null> {
    const [stream] = await this.repository.activeOfHosts([hostId]);
    const allowed = await this.repository.allowedHosts([hostId], now);
    const blocked = await this.repository.blockedAmong(viewerId, [hostId]);
    const matched = await this.repository.matchedAmong(viewerId, [hostId]);
    if (!stream) return null;
    const { visible } = liveVisibility(viewerId, stream, {
      hostAllowed: allowed.has(hostId),
      blocked: blocked.has(hostId),
      matched: matched.has(hostId),
    });
    return visible ? stream.id : null;
  }

  // ---- Member REST endpoints ---------------------------------------------------------------------

  async list(user: AuthUser, now = new Date()): Promise<LiveListView> {
    assertAllowedProfile(await this.repository.findProfile(user.id), now);
    const { streams, matchHostIds } = await this.repository.listActiveForViewer(user.id, now);
    const cards = streams.map((row) => toCard(row, user.id, matchHostIds.has(row.hostId)));
    // Matches first, then viewer count descending.
    cards.sort((a, b) => {
      if (a.mine !== b.mine) return a.mine ? -1 : 1;
      if (a.fromMatch !== b.fromMatch) return a.fromMatch ? -1 : 1;
      return b.viewerCount - a.viewerCount;
    });
    return {
      items: cards,
      can: { practice: true, schedule: true, record: await this.recordings.canRecord() },
    };
  }

  async getOne(user: AuthUser, id: string, now = new Date()): Promise<LiveCardView> {
    assertAllowedProfile(await this.repository.findProfile(user.id), now);
    // A practice is the host's alone: for anyone else this is the 404 of a Live that is not there.
    const stream = await this.repository.findActiveById(id, user.id);
    if (!stream) throw notFound();
    const { visible, fromMatch } = await this.visibleTo(user.id, stream, now);
    if (!visible) throw notFound();
    return this.withRecording(toCard(stream, user.id, fromMatch));
  }

  /** The host's own card says whether the Live is recorded and whether it is happening now. */
  private async withRecording(card: LiveCardView): Promise<LiveCardView> {
    if (!card.mine) return card;
    const flags = await this.recordings.flags(card.id);
    return flags ? { ...card, ...flags } : card;
  }

  /** A report of a Live was dismissed: its recording is released unless another serious report holds it. */
  afterReportDismissed(snapshot: unknown): Promise<void> {
    return this.recordings.afterDismissal(snapshot);
  }

  /** What `ready` says to a page of protocol 5: a row exists, and the recorder is working now. */
  recordingOf(streamId: string): Promise<{ record: boolean; recording: boolean } | null> {
    return this.recordings.flags(streamId);
  }

  /** Live media is relay-only: in production there is no Live without TURN. */
  private iceConfig(
    userId: string,
    now: Date,
  ): { iceServers: IceServer[]; iceTransportPolicy: 'relay' | 'all' } {
    const servers = iceServersFor(this.config.turn, userId, now.getTime());
    const relays = servers.filter((server) => server.credential !== undefined);
    if (relays.length > 0) return { iceServers: relays, iceTransportPolicy: 'relay' };
    if (this.config.isProduction) {
      throw new ServiceUnavailableException({
        detail: 'Live is not available right now',
        code: 'LIVE_UNAVAILABLE',
      });
    }
    return { iceServers: servers, iceTransportPolicy: 'all' };
  }

  async start(
    user: AuthUser,
    input: Omit<StartLiveInput, 'record'> & { record?: boolean },
    now = new Date(),
  ): Promise<LiveCardView> {
    // K1: a Live that asks for the SFU needs it (it has its own TURN); the mesh needs ours.
    if (input.sfu) this.sfu.assertAvailable();
    else this.iceConfig(user.id, now);
    const state = await this.flash.authorState(user.id, now);
    const problem = publishingProblem(state, now, LIVE_PUBLISHING);
    if (problem) throw problem;

    if (input.title !== '' && sharesContact(input.title)) {
      throw new BadRequestException({
        errors: [
          { path: 'title', message: 'Do not include contact details or links in the title' },
        ],
      });
    }

    const result = await this.repository.createStream(
      {
        hostId: user.id,
        title: input.title,
        audience: input.audience,
        sfu: input.sfu,
        practice: input.practice,
        // A practice is never recorded; the others only when the page asked, the disk and the folder allow.
        record: !input.practice && input.sfu && (await this.recordings.plan(input.record === true)),
      },
      now,
    );

    if ('active' in result) {
      throw new ConflictException({
        detail: 'You already have an active Live stream',
        code: 'LIVE_ACTIVE',
      });
    }
    // Generic on purpose, as for an open MINOR report: it names no report.
    if ('held' in result) throw new ForbiddenException('Publishing is not available');

    // The practice this start replaced: its room is closed and its seats are free before the new
    // host's seat is taken, so a practice never causes a LIVE_CAPACITY of its own.
    if (result.replaced) await this.closeStreamRoom(result.replaced, 'replaced', true);

    if (input.sfu) {
      // K2 and K14: no room or no capacity, no Live: the row ends `sfu-error` and the host hears 503.
      try {
        await this.sfu.reserveHost(result.stream.id, user.id, now);
        await this.sfu.ensureRoom(result.stream.id);
      } catch (error) {
        await this.endStreamSafely(result.stream.id, 'sfu-error', {
          hostId: user.id,
          endReason: 'sfu-error',
          now,
        });
        throw error;
      }
    }

    // A practice is not counted: nobody saw it.
    if (!input.practice) void this.metrics.record('live.started', now);
    const loaded = await this.repository.findActiveById(result.stream.id, user.id);
    if (!loaded) {
      // Another start of the host replaced this practice before its seat and room were made: whoever
      // deleted it found no room to close, so it is closed here.
      if (input.practice) await this.closeStreamRoom(result.stream.id, 'replaced', true);
      throw notFound();
    }
    return this.withRecording(toCard(loaded, user.id, false));
  }

  /**
   * `go`: the host's practice becomes the Live. The start's checks are made again (standing, then the
   * held case under the lock), the one write is conditional on the practice, and the camera, the room
   * and the media are never restarted. Idempotent: a Live that is theirs already answers with its card.
   */
  async goLive(
    user: AuthUser,
    id: string,
    now = new Date(),
    wantsRecording = false,
  ): Promise<LiveCardView> {
    if (!(await this.repository.isHostOf(id, user.id))) throw notFound();
    const state = await this.flash.authorState(user.id, now);
    const problem = publishingProblem(state, now, LIVE_PUBLISHING);
    if (problem) throw problem;

    const result = await this.repository.goLive(
      id,
      user.id,
      now,
      await this.recordings.plan(wantsRecording),
    );
    if (!result) throw notFound();
    // Generic on purpose, as for the start.
    if ('held' in result) throw new ForbiddenException('Publishing is not available');

    if (!result.already) {
      void this.metrics.record('live.started', now);
      // On air: the matches are told now. In STARTING or HOST_AWAY the webhook or the reconcile does it.
      if (result.stream.sfuRoom && result.stream.sfuPhase === 'ON_AIR') {
        this.sfu.announceOnAir(id, now);
      }
      this.hooks?.hostLive(id);
      // The host may be on air already: the recorder is asked for now, not at the next sweep.
      if (result.recorded) void this.recordings.syncRecording(id);
    }
    const loaded = await this.repository.findActiveById(id, user.id);
    if (!loaded) throw notFound();
    return this.withRecording(toCard(loaded, user.id, false));
  }

  /**
   * Host ends their own Live stream, whatever their standing or terms. 404 when the
   * caller is not its host or it does not exist; 204 otherwise, also when it had ended already.
   */
  async endByHost(userId: string, id: string, now = new Date()): Promise<void> {
    if (!(await this.repository.isHostOf(id, userId))) throw notFound();
    const ended = await this.endStream(id, 'host-ended', { hostId: userId, now });
    if (ended && !ended.practice) void this.metrics.record('live.ended', now);
  }

  /**
   * What a host reads when their Live has ended, also when the team ended it or they are suspended
   * now (no standing check: it is their own record). 404 for anyone else, for a Live still on and for
   * a practice (its row is gone, or it is not ended).
   */
  async summary(userId: string, id: string): Promise<LiveSummaryView> {
    const row = await this.repository.summaryOf(id, userId);
    if (!row?.endedAt) throw notFound();
    return {
      duration: Math.max(0, Math.floor((row.endedAt.getTime() - row.startedAt.getTime()) / 1000)),
      // The two are counted apart (who connected, and the sockets of the room): never fewer people
      // than were there at once, also for a Live from before the count or one that failed to count.
      watchers: Math.max(row.watchers, row.peakViewers),
      peakViewers: row.peakViewers,
      hearts: row.hearts,
      comments: row.comments,
      newMatches: row.newMatches,
    };
  }

  /** Writes what a room counted, as an increment (the 30-second write). Throws what the write throws. */
  writeCounts(streamId: string, counts: LiveCounts): Promise<void> {
    return this.repository.addCounts(streamId, counts);
  }

  /**
   * Counts that the end did not write go to the room if it is still there (its close writes what
   * is left), else to the row as an increment; a failure here is logged, nothing more can be done.
   */
  private keepCounts(streamId: string, counts: LiveCounts, toRoom: boolean): void {
    if (counts.hearts === 0 && counts.comments === 0) return;
    if (toRoom && this.hooks?.returnCounts(streamId, counts)) return;
    this.repository.addCounts(streamId, counts).catch((error: unknown) => {
      this.logger.warn(`Live summary counts could not be kept: ${String(error)}`);
    });
  }

  async syncViewerCount(streamId: string, count: number): Promise<void> {
    try {
      await this.repository.updateViewerCount(streamId, count);
    } catch (error) {
      this.logger.warn(`Could not sync Live viewer count: ${String(error)}`);
    }
  }

  /** Issues a single-use 30 s WebSocket ticket + TURN credentials for a live room. */
  async issueTicket(
    user: AuthUser,
    id: string,
    now = new Date(),
    /** A page that is a guest and is recovering its media or its chat: the turn goes on. */
    stage = false,
  ): Promise<LiveTicketView> {
    // A Live on the SFU does not use our TURN or the mesh's relay budget; its rows are asked first.
    const onSfu = await this.sfu.isSfu(id);
    const ice = onSfu ? null : this.iceConfig(user.id, now);
    const state = await this.flash.authorState(user.id, now);
    if (!state.exists || !state.active) {
      throw new ForbiddenException('Account is not active');
    }
    assertAllowedProfile(state.profile, now);
    if (state.sharedSuspension) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    const nickname = state.profile?.nickname;
    if (!nickname) throw new ForbiddenException('Profile nickname required');

    const stream = await this.repository.findActiveById(id, user.id);
    if (!stream) throw notFound();

    const isHost = stream.hostId === user.id;
    if (!isHost) {
      if (
        this.hooks?.isKicked(stream.id, user.id) ||
        (onSfu && (await this.sfu.wasKicked(stream.id, user.id)))
      ) {
        throw new ForbiddenException('You were removed from this Live stream');
      }
      if (!(await this.visibleTo(user.id, stream, now)).visible) throw notFound();
      // A block with somebody on camera holds for whoever arrives later, as one with the host does.
      if (onSfu && (await this.guests.blockedWithGuest(stream.id, user.id))) throw notFound();
    }

    // K4 to K8: the SFU token first, so a refusal (capacity, kick, 503) leaves no ticket behind.
    let livekit: SfuAccess | undefined;
    let firstJoin = false;
    if (onSfu) {
      if (isHost) {
        livekit = await this.sfu.hostAccess(stream.id, user.id, nickname, now);
      } else {
        // Only a person on camera who asks with `stage` keeps the guest's grant and seat.
        const onStage = await this.guests.beforeTicket(stream.id, user.id, stage);
        const admitted = await this.sfu.viewerAdmission(
          stream.id,
          user.id,
          now,
          onStage ?? undefined,
        );
        livekit = admitted.access;
        firstJoin = admitted.firstJoin;
      }
    }

    if (!isHost && !onSfu) {
      this.sweepTickets(now.getTime());
      // One pending viewer ticket per person, and one Live at a time: the budget counts the others'
      // tickets and sockets; the caller's own sockets (in this room or another) are the ones their
      // new socket replaces, not extra slots.
      let pending = 0;
      for (const ticket of this.tickets.values()) {
        if (ticket.role === 'viewer' && ticket.userId !== user.id) pending += 1;
      }
      const mine = (this.hooks?.rooms() ?? []).reduce(
        (total, room) =>
          total + room.viewerUserIds.filter((viewerId) => viewerId === user.id).length,
        0,
      );
      const connected = Math.max(0, (this.hooks?.viewerCount() ?? 0) - mine);
      if (connected + pending >= this.config.liveRelayViewerBudget) {
        throw new ServiceUnavailableException({
          detail: 'Live is busy, try again in a moment',
          code: 'LIVE_CAPACITY',
        });
      }
    }

    const token = randomBytes(24).toString('base64url');
    this.sweepTickets(now.getTime());
    if (!isHost) this.revokeViewerTicketsOfUser(user.id);
    this.tickets.set(hashTicket(token), {
      streamId: stream.id,
      hostId: stream.hostId,
      userId: user.id,
      role: isHost ? 'host' : 'viewer',
      nickname,
      verified: state.verified,
      sfu: onSfu,
      ...(firstJoin ? { firstJoin: true } : {}),
      expiresAt: now.getTime() + LIVE_TICKET_TTL_MS,
    });

    return {
      ticket: token,
      expiresIn: Math.floor(LIVE_TICKET_TTL_MS / 1000),
      role: isHost ? 'host' : 'viewer',
      ...(ice ? { iceServers: ice.iceServers, iceTransportPolicy: ice.iceTransportPolicy } : {}),
      ...(livekit ? { livekit } : {}),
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

  /** K9: the host removed a viewer of an SFU Live: no new token, out of the room. */
  async kickFromSfu(streamId: string, userId: string): Promise<void> {
    // The kick first: it is what removes the person today, and a failure of the stage must not stop
    // it. Then a guest who is removed is off camera for good (a `guest-go` still under way sees the
    // kick when it commits and closes its own turn).
    let kickFailure: unknown = null;
    try {
      await this.sfu.kick(streamId, userId);
    } catch (error) {
      kickFailure = error;
    }
    try {
      await this.guests.onKick(streamId, userId);
    } catch (error) {
      this.logger.error(
        `A guest's turn did not end with the kick in Live ${streamId}: ${String(error)}`,
      );
    }
    if (kickFailure !== null) throw kickFailure;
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

  /**
   * Whether the reporter was in the Live. `unknown` when it started before this API boot (the
   * rooms and who attended are in memory): then the report is judged on visibility alone.
   */
  private attendance(stream: LiveRowAny, userId: string): LiveAttendance {
    if (this.closed.get(stream.id)?.attendees.has(userId)) return 'yes';
    if (this.hooks?.attendedBy(stream.id, userId)) return 'yes';
    return stream.startedAt.getTime() < this.bootAt ? 'unknown' : 'no';
  }

  private wasKicked(streamId: string, userId: string): boolean {
    return (
      (this.hooks?.isKicked(streamId, userId) ?? false) ||
      (this.closed.get(streamId)?.kicked.has(userId) ?? false)
    );
  }

  /**
   * Reports a Live (see the case table in the spec): 404 for the host, a Live gone or ended more than
   * 30 minutes ago, someone who never attended, and (when attendance is unknown) someone it is not
   * visible to. A report ends the Live at once only from an attendee who was not kicked or blocked,
   * for a serious reason, and the repository decides it again inside its lock.
   */
  async reportStream(
    reporterId: string,
    input: {
      liveId: string;
      reason: SwipeReportReason;
      details: string | null;
      /** A moderator's report of this comment of the Live. */
      commentId?: string;
    },
    now = new Date(),
  ): Promise<{
    reportId: string;
    reportedId: string;
    nickname: string;
    live: LiveAfterReport;
  } | null> {
    const stream = await this.repository.findAnyById(input.liveId);
    if (!stream || stream.hostId === reporterId) return null;
    if (stream.endedAt && now.getTime() - stream.endedAt.getTime() > LIVE_REPORT_WINDOW_MS) {
      return null;
    }
    // On the SFU, who was in the Live is in the database: it survives a restart (never `unknown`).
    const attendance: LiveAttendance = stream.sfuRoom
      ? (await this.sfu.attended(stream.id, reporterId))
        ? 'yes'
        : 'no'
      : this.attendance(stream, reporterId);
    if (attendance === 'no') return null;
    const kicked = stream.sfuRoom
      ? await this.sfu.wasKicked(stream.id, reporterId)
      : this.wasKicked(stream.id, reporterId);
    if (attendance === 'unknown' && !(await this.visibleTo(reporterId, stream, now)).visible) {
      return null;
    }

    // A report of a comment is a moderator's, for review only: it never ends the Live. Anybody else
    // who sends a `commentId`, and a comment that is not there, get the 404 of a Live that is not
    // there, and it never becomes a report of the Live.
    let comment: { id: string; authorId: string } | undefined;
    if (input.commentId) {
      const authorId = await this.commentReportable(stream, reporterId, input.commentId, {
        attendance,
        kicked,
      });
      if (!authorId) return null;
      comment = { id: input.commentId, authorId };
    }

    const mayEnd =
      !comment &&
      attendance === 'yes' &&
      stream.status === 'LIVE' &&
      LIVE_IMMEDIATE_END_REASONS.has(input.reason) &&
      !kicked &&
      !(await this.repository.isBlockedBetween(reporterId, stream.hostId));
    const inRoom = this.hooks?.transcriptOf(input.liveId) ?? [];
    const transcript =
      inRoom.length > 0 ? inRoom : (this.closed.get(input.liveId)?.transcript ?? []);
    const result = await this.repository.reportLiveStream(
      {
        reporterId,
        streamId: input.liveId,
        reason: input.reason,
        details: input.details,
        transcript,
        mayEnd,
        ...(comment ? { comment } : {}),
      },
      now,
    );
    if (!result) return null;

    void this.metrics.record('live.reported', now);
    if (result.ended) {
      await this.endStream(input.liveId, 'moderation', { written: true });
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
      reportedId: result.reportedId,
      nickname: result.reportedNickname,
      live: result.ended ? 'ended' : result.onAir ? 'on-air' : 'over',
    };
  }

  /**
   * The author of the comment a moderator reports, or null (a 404): the reporter is a moderator of
   * that Live now (the room's memory, or the closed room's for 30 minutes), attended and was not
   * removed, the comment is one of the last 30 lines with its author (never a question, never the
   * reporter's own) and its author has no block with the reporter.
   */
  private async commentReportable(
    stream: LiveRowAny,
    reporterId: string,
    commentId: string,
    facts: { attendance: LiveAttendance; kicked: boolean },
  ): Promise<string | null> {
    if (!stream.sfuRoom || facts.attendance !== 'yes' || facts.kicked) return null;
    const closed = this.closed.get(stream.id);
    const moderator =
      this.hooks?.isModerator(stream.id, reporterId) ?? closed?.moderators.has(reporterId) ?? false;
    if (!moderator) return null;
    const inRoom = this.hooks?.commentAuthorOf(stream.id, commentId) ?? null;
    const authorId =
      inRoom ??
      (closed?.transcript.some((line) => line.id === commentId && !line.question)
        ? (closed.authors.get(commentId) ?? null)
        : null);
    if (!authorId || authorId === reporterId) return null;
    if (await this.repository.isBlockedBetween(reporterId, authorId)) return null;
    return authorId;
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
        reviewHoldsUntil: liveReviewHoldsUntil(row.reviewedAt)?.toISOString() ?? null,
        guests: (row.guests ?? []).map((guest) => guest.user.swipeProfile?.nickname ?? '—'),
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
    if (!updated) throw notFound();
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
    // A practice is nobody's to end but its host's: for the team it is not there.
    if (await this.repository.isPractice(id)) throw notFound();
    const ended = await this.endStream(id, 'moderation', {
      status: 'ENDED_BY_TEAM',
      endReason: reason ?? 'Ended by moderation review',
      reviewed: true,
      now,
    });
    if (!ended) throw notFound();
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
