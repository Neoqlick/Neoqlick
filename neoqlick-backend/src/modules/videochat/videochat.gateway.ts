import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Subscription } from 'rxjs';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { SfuRoomGoneTracker } from '../../common/sfu/sfu-room-tracker.js';
import { roomCreatedAt, type SfuEvent } from '../../common/sfu/sfu-event.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { clientIp, ownUpgrade, rejectUpgrade, WS_PATHS } from '../../common/websocket/websocket.js';
import { GeoCountryService } from './geo-country.service.js';
import { hasFilters, Matchmaker, WindowLimiter, type Participant } from './matchmaker.js';
import {
  clientMessageSchema,
  GROUP_MAX,
  type CallEndReason,
  type ClientMessage,
  type GroupContact,
  type GroupInviteEndReason,
  type GroupMember,
  type MediaAccess,
  type PartnerProfile,
  type PublicProfile,
  type ReportReason,
  type ServerMessage,
  type VideochatErrorCode,
} from './videochat.schemas.js';
import { VideochatStatsService } from './videochat-stats.service.js';
import { VideochatPushService } from './videochat-push.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import { VideochatService, type TranscriptLine } from './videochat.service.js';
import {
  GROUP_MAX_PEOPLE,
  PAIR_MAX_PEOPLE,
  VideochatMedia,
  VideochatMediaError,
} from './videochat-media.service.js';
import {
  BOOT_GRACE_MS,
  callIdOfRoom,
  checkMediaToken,
  contactCallPath,
  decideDrop,
  decideFinished,
  decideJoin,
  decideJoinCheck,
  decideJoinWindow,
  decideLeft,
  decideOrphans,
  DROP_MS,
  groupIdOfRoom,
  groupInviteFits,
  groupRoom,
  isStaleEvent,
  pairRoom,
  pathOf,
  PAIR_JOIN_MS,
  RESTORING_MS,
  ROOM_GONE_MS,
  SFU_HOLD_MS,
} from './videochat-media.rules.js';
import {
  DETACH_MS,
  newNonce,
  openResume,
  RESUME_REISSUE_MS,
  RESUME_TOKEN_TTL_MS,
  resumeKey,
  sealResume,
  type ResumeClaim,
} from './videochat-resume.js';

/** Where browsers open the signaling socket (Nginx maps wss://videochat.neoqlick.com/ws here). */
export const VIDEOCHAT_WS_PATH = WS_PATHS.videochat;
/** Largest message accepted (an SDP offer is a few KB). */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** A socket must authenticate within this time. */
const AUTH_TIMEOUT_MS = 5_000;
/**
 * Past the limit of searches that follow a pairing (`limits.next`, 20 a minute), the old pairing still
 * ends and the search starts after this wait. Protection against programs: a person who presses Next
 * fast waits a few seconds at most, and is never left on "searching" with no search.
 */
const SEARCH_WAIT_MS = 4_000;

/** New TURN credentials are sent this often (they last 24 to 48 hours). */
export const ICE_REFRESH_MS = 4 * 60 * 60 * 1000;
/** Open sockets per IP (several tabs or people behind one router, but not a flood). */
const MAX_SOCKETS_PER_IP = 5;
/** After a call, the same two people aren't paired again for this long. */
const REMATCH_COOLDOWN_MS = 60_000;
/** People met in this time are matched only when nobody new is waiting… */
const RECENT_MS = 24 * 60 * 60 * 1000;
/** …remembering at most this many per account. */
const RECENT_MAX = 20;
/** A call that just ended can still be reported or blocked for this long. */
const REPORT_WINDOW_MS = 5 * 60_000;
/** Calls a connection remembers by reference. */
const MAX_REFS = 10;
/** Text messages of a call kept for a report. */
const TRANSCRIPT_LINES = 30;
/** Sent every 30 s; a socket that didn't answer the previous one is dropped. */
const HEARTBEAT_MS = 30_000;
/** Someone waiting alone this long makes the API notify people who asked to know. */
const PUSH_WAIT_MS = 20_000;
/** How often people left waiting are paired again (a cooldown ran out) and told who else waits. */
const REMATCH_EVERY_MS = 5_000;
/** A call to a contact rings this long before it counts as declined. */
const RING_MS = 30_000;
/** An invitation to a group waits this long for an answer. */
const GROUP_INVITE_MS = 60_000;
/** Text messages of a group kept for a report. */
const GROUP_TRANSCRIPT_LINES = 100;
/** How often the API checks whether it is peak time (Web Push alerts). */
const PEAK_EVERY_MS = 5 * 60_000;
/** Tokens of a call or group kept per person (the newest ones: the client holds one of them). */
const NONCES_KEPT = 3;
/** Close code of a deploy: the client waits a few seconds and comes back. */
export const SERVICE_RESTART_CODE = 1012;
/** How long a socket may take to answer the 1012 close before it is terminated. */
export const SHUTDOWN_CLOSE_MS = 5000;

/** How often the API compares its rooms on the SFU with its memory and renews their seats. */
const MEDIA_RECONCILE_MS = 60_000;

/** The pairing of a call on the SFU: its room, who it was issued to and what the webhook told. */
interface PairMedia {
  room: string;
  kind: 'random' | 'contact';
  /** `pending` from the pairing until `matched` is sent; `ended` once it is over, for good. */
  state: 'pending' | 'active' | 'ended';
  /** The two connections' ids (stable across a resume), the one that makes the offer first. */
  people: [string, string];
  /** The two accounts, in the same order. */
  users: [string, string];
  /** Identity to account: the only ones the API issued for this room. */
  identities: Map<string, string>;
  /** When the pairing became active (ms): `matched` was sent, or the call was restored. */
  activeAt: number;
  /** Identities whose join the webhook (or a restore) confirmed. */
  joined: Set<string>;
  /** When the newest event of each identity happened (ms): an older one is ignored. */
  lastEventAt: Map<string, number>;
  /** Members whose media left, with the 20 s timer and how many times the SFU was asked. */
  drops: Map<string, { timer: NodeJS.Timeout; checks: number }>;
  joinTimer?: NodeJS.Timeout;
  /** After a `room_finished` that was not ours: the room is made again when somebody asks. */
  restoring?: { timer: NodeJS.Timeout };
  /** A contact call: the ring it came from, for the ones who hear `call-ended`. */
  ring?: { id: string; calleeId: string; calleeWasWaiting: boolean };
}

/** The room of a group on the SFU. */
interface GroupMedia {
  room: string;
  lastEventAt: Map<string, number>;
}

/** A call that was running when the API restarted: the first of its two people to return. */
interface Restoring {
  connection: Connection;
  claim: ResumeClaim;
  timer: NodeJS.Timeout;
}

const ANONYMOUS: PublicProfile = {
  nickname: null,
  gender: null,
  country: null,
  language: null,
  interests: [],
  verified: false,
};

/** A contact being called: rings until they answer, `RING_MS` pass, or either side moves. */
interface Ring {
  id: string;
  from: Connection;
  to: Connection;
  timer: NodeJS.Timeout;
  /** The contact was searching when the call came: they search again if it doesn't start. */
  toWasWaiting: boolean;
}

/** A group call between mutual contacts (in memory, up to GROUP_MAX people). */
interface Group {
  id: string;
  /** By connection id. */
  members: Map<string, Connection>;
  /** Pending invitations, by the invited account's id. */
  invites: Map<string, GroupInvite>;
  /** The group's last text messages, for a report. */
  lines: Array<{ userId: string; text: string; at: string }>;
  /** The group runs on the SFU (its creator's path). */
  media?: GroupMedia;
}

interface GroupInvite {
  from: Connection;
  to: Connection;
  timer: NodeJS.Timeout;
  /** The invited person is not told: a member blocked them, and it ends as unanswered. */
  silent?: boolean;
}

interface CallLog {
  /** Shared by both sides, and in their resume tokens (never a reference: it names no account). */
  id?: string;
  /** The account that makes the WebRTC offer. */
  initiatorId?: string;
  lines: Array<{ userId: string; text: string; at: string }>;
  /** When the call started (ms), for the anonymous statistics. */
  startedAt?: number;
  /** How long the two waited before it, on average (ms). */
  waitedMs?: number | null;
  /** The call runs on the SFU (`media: 'sfu'`): its room and memory. */
  media?: PairMedia;
}

/** Who a Block or Report reaches after a failed write. */
type Retry = { userId: string; call: CallLog; ref?: string; nickname?: string | null };

/** What a call reference stands for (per connection; nothing leaves the server but the key). */
interface CallRef {
  userId: string;
  call: CallLog;
  /** The nickname the person showed in that call: the list of blocks keeps it. */
  nickname?: string | null;
  /** Set when the call ended: the reference lasts `REPORT_WINDOW_MS` from then. */
  endedAt?: number;
}

interface Connection {
  id: string;
  socket: WebSocket;
  ip: string;
  alive: boolean;
  authTimer?: NodeJS.Timeout;
  /** Fires when this person has waited alone long enough to notify others (Web Push). */
  waitTimer?: NodeJS.Timeout;
  /** Since when this person has been looking for someone (ms), for the statistics. */
  searchingSince?: number;
  /** The last `waiting` this person was told (to send only changes). */
  waitingSent?: string;
  /** A search waiting a few seconds to start (past the limit of searches that follow a pairing). */
  searchTimer?: NodeJS.Timeout;
  /** This person ended a pairing with `leave`: their next `join` counts as a search after it. */
  leftPairing?: boolean;
  participant?: Participant;
  /** A ticket is being redeemed: no second `auth` is taken meanwhile. */
  authenticating?: boolean;
  /** While the block list is read: blocks that land meanwhile, merged into the participant. */
  joining?: { userId: string; blocked: Set<string> };
  /** The call to or from a contact ringing now. */
  ring?: string;
  /** What partners see of this person. */
  profile?: PublicProfile;
  /** The country this socket connects from (looked up once, in memory only, never stored). */
  connectedCountry: string | null;
  /** The path this page announced (`media: 'sfu'`); absent: the older relay path. */
  media?: 'sfu';
  /** This search was already told `media-unavailable`: one error per search. */
  mediaErrorSent?: boolean;
  /** A group invitation is being answered (its seat and token are being made). */
  answering?: boolean;
  /** The server is taking this person out (a suspension): their leave is a forced one. */
  forcedOut?: boolean;
  call?: CallLog;
  /** The call that ended last, for a report or block right after it. */
  last?: { userId: string; call: CallLog; endedAt: number; nickname?: string | null };
  /** Members of a group that this person or they left: reportable for 5 minutes (`MAX_REFS`). */
  former: Map<
    string,
    { userId: string; call: CallLog; group: Group; endedAt: number; nickname?: string | null }
  >;
  /** The calls this person can still report or block by reference (at most `MAX_REFS`). */
  refs: Map<string, CallRef>;
  /** The reference of the call going on. */
  callRef?: string;
  /** Blocks and reports being written by this person ("block:<id>", "report:<id>"). */
  writing: Set<string>;
  /** The group call this person is in. */
  group?: Group;
  /** Groups that invited this person and wait for an answer. */
  groupInvites: Set<string>;
  /** The last people-online count this person was told (to send only changes). */
  onlineSent?: number;
  /** The resume tokens issued for the call or group going on, and the timer that renews them. */
  resume: { nonces: string[]; timer?: NodeJS.Timeout };
  /** Sends fresh TURN credentials every `ICE_REFRESH_MS`. */
  iceTimer?: NodeJS.Timeout;
  /**
   * Set while the socket is closed but the call or the group member is kept for `DETACH_MS`: the
   * connection stays where it was (a ghost) and the person's next socket takes its place.
   */
  detached?: { timer: NodeJS.Timeout; kind: 'call' | 'group' };
  /** The socket's IP was already released (a ghost holds none). */
  ipReleased?: boolean;
  limits: {
    all: WindowLimiter;
    next: WindowLimiter;
    chat: WindowLimiter;
    signal: WindowLimiter;
    reports: WindowLimiter;
    blocks: WindowLimiter;
    likes: WindowLimiter;
    calls: WindowLimiter;
    media: WindowLimiter;
  };
}

/**
 * The video chat's signaling server: a WebSocket on the API's HTTP server. It authenticates each
 * socket with a single-use ticket, pairs people at random and relays WebRTC negotiation and text
 * messages between the two of a call. Media never passes through it.
 */
@Injectable()
export class VideochatGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(VideochatGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private readonly matchmaker = new Matchmaker();
  private readonly connections = new Map<string, Connection>();
  private readonly byUser = new Map<string, Connection>();
  /** Per account, who they met and when (in memory). */
  private readonly recentPartners = new Map<string, Map<string, number>>();
  private readonly socketsPerIp = new Map<string, number>();
  private readonly rings = new Map<string, Ring>();
  private readonly groups = new Map<string, Group>();
  /** Calls and group members kept after their socket closed, by account. */
  private readonly ghosts = new Map<string, Connection>();
  /** After a restart: the first of two people to resume a call, by the call's id. */
  private readonly restoring = new Map<string, Restoring>();
  private readonly bootedAt = Date.now();
  /** The calls on the SFU by room (from before their room is made until they end). */
  private readonly pairRooms = new Map<string, CallLog>();
  /** Rooms the SFU lost: since when. */
  private readonly gone = new SfuRoomGoneTracker();
  private mediaReconciler?: NodeJS.Timeout;
  private shuttingDown = false;
  private key?: Buffer;
  private server?: Server;
  private heartbeat?: NodeJS.Timeout;
  private rematcher?: NodeJS.Timeout;
  private peakChecker?: NodeJS.Timeout;
  private suspensions?: Subscription;
  /** The shared safety of the 18+ apps: blocks and suspensions from anywhere. */
  private adultEvents: Subscription[] = [];
  private readonly onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) =>
    this.upgrade(request, socket, head);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly videochat: VideochatService,
    private readonly config: AppConfigService,
    private readonly push: VideochatPushService,
    private readonly statistics: VideochatStatsService,
    private readonly adult: AdultEvents,
    private readonly geo: GeoCountryService,
    /** Absent only where a test builds the gateway for the older path alone. */
    private readonly mediaService?: VideochatMedia,
  ) {}

  /** The SFU side (rooms, seats, tokens); reached only by pages that announce `media: 'sfu'`. */
  private get media(): VideochatMedia {
    return this.mediaService as VideochatMedia;
  }

  onApplicationBootstrap(): void {
    this.server = this.adapterHost.httpAdapter.getHttpServer() as Server;
    this.server.on('upgrade', this.onUpgrade);
    this.wss.on('connection', (socket: WebSocket, request: IncomingMessage) =>
      this.connected(socket, request),
    );
    this.heartbeat = setInterval(() => this.ping(), HEARTBEAT_MS);
    this.heartbeat.unref();
    this.rematcher = setInterval(() => this.rematch(), REMATCH_EVERY_MS);
    this.rematcher.unref();
    if (this.config.nodeEnv !== 'test') {
      this.peakChecker = setInterval(() => this.checkPeak(), PEAK_EVERY_MS);
      this.peakChecker.unref();
      this.mediaReconciler = setInterval(
        () => this.later(this.reconcileMedia()),
        MEDIA_RECONCILE_MS,
      );
      this.mediaReconciler.unref();
    }
    if (this.mediaService) {
      const handler = (event: SfuEvent, now: Date) => this.onMediaEvent(event, now);
      this.media.register('VIDEOCHAT_PAIR', handler);
      this.media.register('VIDEOCHAT_GROUP', handler);
    }
    this.suspensions = this.videochat.suspensions.subscribe((userId) => this.suspended(userId));
    this.adultEvents = [
      this.adult.suspended.subscribe((userId) => this.suspended(userId)),
      // Deactivated or deleted accounts leave the call as a suspended one does.
      this.adult.standing.subscribe(({ userId, scope, cause }) => {
        if (scope === 'ALL' && cause !== 'SUSPENDED') this.suspended(userId);
      }),
      this.adult.blocking.subscribe(({ a, b }) => this.addBlock(a, b)),
      this.adult.blocked.subscribe(({ a, b }) => this.blockedElsewhere(a, b)),
    ];
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    this.server?.off('upgrade', this.onUpgrade);
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.rematcher) clearInterval(this.rematcher);
    if (this.peakChecker) clearInterval(this.peakChecker);
    if (this.mediaReconciler) clearInterval(this.mediaReconciler);
    // A deploy never ends a call on the SFU: from here on nothing deletes a room, removes a person
    // or releases a seat (`shuttingDown`), and the timers of the pairings stop.
    for (const call of this.pairRooms.values()) this.clearPairTimers(call.media as PairMedia);
    this.suspensions?.unsubscribe();
    for (const subscription of this.adultEvents) subscription.unsubscribe();
    for (const ghost of this.ghosts.values()) {
      if (ghost.detached) clearTimeout(ghost.detached.timer);
    }
    this.ghosts.clear();
    for (const slot of this.restoring.values()) clearTimeout(slot.timer);
    this.restoring.clear();
    // A deploy: every socket hears 1012 (the clients come back after a few seconds, and a call
    // is taken back with its resume token) instead of an abnormal close.
    const closing: Connection[] = [];
    for (const connection of this.connections.values()) {
      if (connection.resume.timer) clearInterval(connection.resume.timer);
      if (connection.iceTimer) clearInterval(connection.iceTimer);
      if (connection.detached) continue;
      connection.socket.close(SERVICE_RESTART_CODE, 'Service restart');
      closing.push(connection);
    }
    // `ws` waits up to 30 s for the close handshake, longer than the grace before SIGKILL: a
    // client that never answers is cut off after a few seconds, before the server closes.
    const open = () => closing.filter((c) => c.socket.readyState !== WebSocket.CLOSED);
    for (let waited = 0; open().length > 0 && waited < SHUTDOWN_CLOSE_MS; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    for (const connection of open()) connection.socket.terminate();
    this.wss.close();
  }

  /** People waiting and calls going on, for monitoring, and what is left on the older relay path. */
  get stats(): {
    online: number;
    waiting: number;
    calls: number;
    olderPath: { waiting: number; calls: number; groups: number; turnCredentials: number };
  } {
    return {
      online: this.byUser.size,
      waiting: this.matchmaker.waitingCount,
      calls: this.matchmaker.callCount,
      olderPath: {
        waiting: this.matchmaker.olderWaitingCount,
        calls: this.matchmaker.olderCallCount,
        groups: [...this.groups.values()].filter((group) => !group.media).length,
        turnCredentials: this.turnCredentialsSent,
      },
    };
  }

  /** Whether an account is in the video chat now, and in a call (or ringing). */
  presence(userId: string): { online: boolean; busy: boolean } {
    const connection = this.byUser.get(userId);
    if (!connection) return { online: false, busy: false };
    return {
      online: true,
      busy: this.isBusy(connection),
    };
  }

  /** In a call, a group, or ringing. */
  private isBusy(connection: Connection): boolean {
    return !!connection.ring || !!connection.group || !!this.matchmaker.partnerOf(connection.id);
  }

  // --- Connection lifecycle ------------------------------------------------------------------

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!ownUpgrade(request, socket, VIDEOCHAT_WS_PATH)) return;
    const origin = request.headers.origin?.replace(/\/+$/, '');
    const originAllowed = origin
      ? this.config.videochatOrigins.includes(origin)
      : !this.config.isProduction;
    if (!originAllowed) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    const ip = clientIp(request);
    if ((this.socketsPerIp.get(ip) ?? 0) >= MAX_SOCKETS_PER_IP) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.wss.emit('connection', ws, request);
    });
  }

  private connected(socket: WebSocket, request: IncomingMessage): void {
    const ip = clientIp(request);
    this.socketsPerIp.set(ip, (this.socketsPerIp.get(ip) ?? 0) + 1);
    const connection: Connection = {
      id: randomUUID(),
      socket,
      ip,
      connectedCountry: this.geo.country(ip),
      alive: true,
      groupInvites: new Set(),
      writing: new Set(),
      refs: new Map(),
      former: new Map(),
      resume: { nonces: [] },
      limits: {
        all: new WindowLimiter(400, 60_000),
        next: new WindowLimiter(20, 60_000),
        chat: new WindowLimiter(20, 10_000),
        signal: new WindowLimiter(200, 60_000),
        reports: new WindowLimiter(5, 60_000),
        blocks: new WindowLimiter(5, 60_000),
        likes: new WindowLimiter(5, 60_000),
        calls: new WindowLimiter(10, 60_000),
        media: new WindowLimiter(20, 60_000),
      },
    };
    this.connections.set(connection.id, connection);
    connection.authTimer = setTimeout(() => {
      if (!connection.participant) this.close(connection, 4401, 'Authentication timeout');
    }, AUTH_TIMEOUT_MS);

    socket.on('pong', () => {
      connection.alive = true;
    });
    socket.on('message', (raw: RawData, isBinary: boolean) => {
      void this.received(connection, raw, isBinary).catch((error: unknown) => {
        this.logger.error(`Videochat message failed: ${String(error)}`);
      });
    });
    socket.on('close', () => this.disconnected(connection, true));
    socket.on('error', () => socket.terminate());
  }

  /**
   * A socket is gone. `detachable`: the socket just closed (not the server hanging up on the person
   * for a suspension, a limit or a bad ticket), so a call or a group that is going on is kept for
   * `DETACH_MS` and the person's next socket can take it back (`resume`).
   */
  private disconnected(connection: Connection, detachable = false): void {
    if (!this.connections.has(connection.id)) return;
    if (connection.iceTimer) clearInterval(connection.iceTimer);
    connection.iceTimer = undefined;
    if (connection.detached) {
      // Already kept: a second close changes nothing; anything else ends it for good.
      if (detachable) return;
      clearTimeout(connection.detached.timer);
      connection.detached = undefined;
      const userId = connection.participant?.userId;
      if (userId && this.ghosts.get(userId) === connection) this.ghosts.delete(userId);
    } else if (detachable && this.detach(connection)) {
      return;
    }
    this.connections.delete(connection.id);
    this.dropRestoring(connection);
    this.stopReissue(connection);
    if (connection.authTimer) clearTimeout(connection.authTimer);
    if (connection.waitTimer) clearTimeout(connection.waitTimer);
    this.clearSearchTimer(connection);
    if (connection.ring) this.finishRing(connection.ring, 'offline', connection);
    this.endCall(connection);
    this.leaveGroup(connection);
    for (const groupId of connection.groupInvites) {
      const group = this.groups.get(groupId);
      const userId = connection.participant?.userId;
      if (group && userId) this.endInvite(group, userId, 'offline', connection);
    }
    if (connection.participant && this.byUser.get(connection.participant.userId) === connection) {
      this.byUser.delete(connection.participant.userId);
    }
    this.releaseIp(connection);
  }

  private releaseIp(connection: Connection): void {
    if (connection.ipReleased) return;
    connection.ipReleased = true;
    const count = (this.socketsPerIp.get(connection.ip) ?? 1) - 1;
    if (count <= 0) this.socketsPerIp.delete(connection.ip);
    else this.socketsPerIp.set(connection.ip, count);
  }

  /**
   * Keeps what the closed socket had in a call or a group for `DETACH_MS`, and tells who is with
   * them. False when there is nothing worth keeping (searching, ringing, alone, shutting down).
   */
  private detach(connection: Connection): boolean {
    const me = connection.participant;
    if (this.shuttingDown || !me || connection.ring || this.ghosts.has(me.userId)) return false;
    const pair = this.matchmaker.partnerOf(connection.id);
    const partner = pair ? this.connections.get(pair.id) : undefined;
    const group = connection.group;
    let kind: 'call' | 'group';
    if (pair && partner && connection.call?.id && connection.call.media?.state !== 'pending') {
      kind = 'call';
    } else if (
      !pair &&
      group &&
      [...group.members.values()].some((member) => member !== connection)
    ) {
      kind = 'group';
    } else {
      return false;
    }
    if (connection.authTimer) clearTimeout(connection.authTimer);
    if (connection.waitTimer) clearTimeout(connection.waitTimer);
    this.clearSearchTimer(connection);
    if (connection.resume.timer) clearInterval(connection.resume.timer);
    connection.resume.timer = undefined;
    const timer = setTimeout(() => this.expire(connection), DETACH_MS);
    timer.unref();
    connection.detached = { timer, kind };
    this.ghosts.set(me.userId, connection);
    if (this.byUser.get(me.userId) === connection) this.byUser.delete(me.userId);
    this.releaseIp(connection);
    if (kind === 'call' && partner && !partner.detached) {
      this.send(partner, { type: 'partner-reconnecting' });
    }
    if (kind === 'group' && group) {
      for (const member of group.members.values()) {
        if (member !== connection && !member.detached) {
          this.send(member, { type: 'group-reconnecting', memberId: connection.id });
        }
      }
    }
    return true;
  }

  /** The kept call or member was not taken back in time: it ends as a hang-up always did. */
  private expire(ghost: Connection): void {
    if (!ghost.detached) return;
    this.disconnected(ghost);
  }

  /** An `answer` that accepts a ring that exists for this socket (a decline keeps the kept call). */
  private acceptsRing(connection: Connection, message: { callId: string; accept: boolean }) {
    const ring = this.rings.get(message.callId);
    return message.accept && !!ring && ring.to === connection;
  }

  /** The same for a `group-answer` and the invite waiting for this socket. */
  private acceptsInvite(connection: Connection, message: { groupId: string; accept: boolean }) {
    const me = connection.participant as Participant;
    const invite = this.groups.get(message.groupId)?.invites.get(me.userId);
    return message.accept && !!invite && invite.to === connection && !invite.silent;
  }

  /** The account's kept call ends now (they started something else: Next, Stop, a new search). */
  private dropGhost(userId: string): void {
    const ghost = this.ghosts.get(userId);
    if (ghost) this.disconnected(ghost);
  }

  /** The connection of an account, or its kept ghost. */
  private liveOrGhost(userId: string): Connection | undefined {
    return this.byUser.get(userId) ?? this.ghosts.get(userId);
  }

  private ping(): void {
    this.forgetOldPartners();
    for (const connection of this.connections.values()) {
      if (connection.detached) continue;
      if (!connection.alive) {
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
  }

  // --- Messages ------------------------------------------------------------------------------

  private async received(connection: Connection, raw: RawData, isBinary: boolean): Promise<void> {
    if (!connection.limits.all.take()) {
      this.close(connection, 4429, 'Too many messages');
      return;
    }
    // A socket that closed while its message was in flight does nothing.
    if (!this.connections.has(connection.id)) return;
    let message: ClientMessage;
    try {
      if (isBinary) throw new Error('binary');
      const text = Array.isArray(raw) ? Buffer.concat(raw).toString() : raw.toString();
      const parsed = clientMessageSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error('invalid');
      message = parsed.data;
    } catch {
      this.error(connection, 'bad-message');
      return;
    }

    if (message.type === 'auth') {
      await this.authenticate(connection, message.ticket, message.media);
      return;
    }
    const me = connection.participant;
    if (!me) {
      this.error(connection, 'not-authenticated');
      return;
    }
    if (message.type === 'resume') {
      this.resume(connection, message.token);
      return;
    }
    // Starting something else while the old call is kept ends the old call (a normal end).
    if (
      message.type === 'join' ||
      message.type === 'next' ||
      message.type === 'leave' ||
      message.type === 'call' ||
      message.type === 'group-invite' ||
      (message.type === 'answer' && this.acceptsRing(connection, message)) ||
      (message.type === 'group-answer' && this.acceptsInvite(connection, message))
    ) {
      this.dropGhost(me.userId);
      this.dropRestoring(connection);
    }
    // A Next for a call that already ended must not end the one that began since.
    if (
      message.type === 'next' &&
      message.ref !== undefined &&
      message.ref !== connection.callRef &&
      this.matchmaker.partnerOf(connection.id)
    ) {
      return;
    }
    // Searching, skipping or stopping also hangs up a contact's call that is ringing.
    if (
      connection.ring &&
      (message.type === 'join' || message.type === 'next' || message.type === 'leave')
    ) {
      this.finishRing(connection.ring, 'cancelled', connection);
    }
    // Searching or skipping leaves a group call.
    if (connection.group && (message.type === 'join' || message.type === 'next')) {
      this.leaveGroup(connection);
    }
    switch (message.type) {
      case 'join':
        if (
          !this.matchmaker.partnerOf(connection.id) &&
          !this.matchmaker.isWaiting(connection.id)
        ) {
          // A page on the SFU path says so on `auth` and on each `join`; the socket keeps it.
          if (message.media === 'sfu' && connection.media !== 'sfu') {
            connection.media = 'sfu';
            me.media = 'sfu';
          }
          // A search waiting its few seconds is the search: a second one does not jump the queue.
          if (connection.searchTimer) return;
          if (connection.leftPairing) {
            connection.leftPairing = false;
            this.searchAfterPairing(connection);
          } else {
            connection.mediaErrorSent = false;
            this.join(connection);
          }
        }
        return;
      case 'next':
        this.endCall(connection);
        this.searchAfterPairing(connection);
        return;
      case 'media-token':
        if (!connection.limits.media.take()) return this.error(connection, 'rate-limited');
        await this.mediaToken(connection);
        return;
      case 'leave':
        this.clearSearchTimer(connection);
        // Leaving a pairing and searching again is a Next by other means: it is counted as one.
        connection.leftPairing = !!this.matchmaker.partnerOf(connection.id);
        this.endCall(connection);
        this.matchmaker.remove(connection.id);
        connection.searchingSince = undefined;
        return;
      case 'widen':
        // Only while waiting and with filters to ignore; the next search uses them again.
        if (!this.matchmaker.isWaiting(connection.id) || !hasFilters(me.prefs) || me.widened)
          return;
        me.widened = true;
        this.rematch();
        return;
      case 'signal': {
        if (!connection.limits.signal.take()) return this.error(connection, 'rate-limited');
        const partner = this.partnerConnection(connection);
        if (!partner) return this.error(connection, 'no-partner');
        this.send(partner, { type: 'signal', data: message.data });
        return;
      }
      case 'chat': {
        if (!connection.limits.chat.take()) return this.error(connection, 'rate-limited');
        const partner = this.partnerConnection(connection);
        // A partner whose socket closed is kept, but a message cannot reach them: said, not lost.
        if (!partner || partner.detached || !connection.call) {
          return this.error(connection, 'no-partner');
        }
        connection.call.lines.push({
          userId: me.userId,
          text: message.text,
          at: new Date().toISOString(),
        });
        if (connection.call.lines.length > TRANSCRIPT_LINES) connection.call.lines.shift();
        this.send(partner, { type: 'chat', text: message.text });
        return;
      }
      case 'typing': {
        if (!connection.limits.signal.take()) return;
        const partner = this.partnerConnection(connection);
        if (partner) this.send(partner, { type: 'typing', on: message.on });
        return;
      }
      case 'react': {
        if (!connection.limits.chat.take()) return this.error(connection, 'rate-limited');
        const partner = this.partnerConnection(connection);
        if (!partner || partner.detached) return this.error(connection, 'no-partner');
        this.send(partner, { type: 'react', emoji: message.emoji });
        return;
      }
      case 'report':
        if (!connection.limits.reports.take()) {
          return this.error(connection, 'rate-limited', message.ref);
        }
        await this.report(connection, message.reason, message.details, message.ref);
        return;
      case 'block':
        if (!connection.limits.blocks.take()) {
          return this.error(connection, 'rate-limited', message.ref);
        }
        await this.block(connection, message.ref);
        return;
      case 'like':
        if (!connection.limits.likes.take()) return this.error(connection, 'rate-limited');
        await this.like(connection, message.ref);
        return;
      case 'call':
        if (!connection.limits.calls.take()) return this.error(connection, 'rate-limited');
        await this.call(connection, message.contactId);
        return;
      case 'answer':
        this.answer(connection, message.callId, message.accept);
        return;
      case 'group-invite':
        if (!connection.limits.calls.take()) return this.error(connection, 'rate-limited');
        await this.groupInvite(connection, message.contactId);
        return;
      case 'group-answer':
        this.groupAnswer(connection, message.groupId, message.accept);
        return;
      case 'group-leave':
        this.leaveGroup(connection);
        return;
      case 'group-signal': {
        if (!connection.limits.signal.take()) return this.error(connection, 'rate-limited');
        const target = connection.group?.members.get(message.to);
        if (!target || target === connection) return this.error(connection, 'not-in-group');
        this.send(target, { type: 'group-signal', from: connection.id, data: message.data });
        return;
      }
      case 'group-chat': {
        if (!connection.limits.chat.take()) return this.error(connection, 'rate-limited');
        const group = connection.group;
        if (!group) return this.error(connection, 'not-in-group');
        group.lines.push({ userId: me.userId, text: message.text, at: new Date().toISOString() });
        if (group.lines.length > GROUP_TRANSCRIPT_LINES) group.lines.shift();
        for (const member of group.members.values()) {
          if (member !== connection)
            this.send(member, { type: 'group-chat', from: connection.id, text: message.text });
        }
        return;
      }
      case 'group-report':
        if (!connection.limits.reports.take()) {
          return this.error(connection, 'rate-limited', message.ref);
        }
        await this.groupReport(
          connection,
          message.memberId,
          message.reason,
          message.details,
          message.ref,
        );
        return;
      case 'group-block':
        if (!connection.limits.blocks.take()) {
          return this.error(connection, 'rate-limited', message.ref);
        }
        await this.groupBlock(connection, message.memberId, message.ref);
        return;
      case 'group-contacts':
        if (!connection.limits.calls.take()) return this.error(connection, 'rate-limited');
        await this.groupContacts(connection);
        return;
    }
  }

  private async authenticate(connection: Connection, ticket: string, media?: 'sfu'): Promise<void> {
    if (connection.participant || connection.authenticating) return;
    connection.authenticating = true;
    if (media === 'sfu') connection.media = 'sfu';
    const userId = this.videochat.redeemTicket(ticket);
    // Registered from the start, so a block or a suspension landing from here on finds this socket.
    const blocked = new Set<string>();
    if (userId) connection.joining = { userId, blocked };
    const access = userId ? await this.videochat.connection(userId) : undefined;
    if (!userId || !access?.allowed) {
      this.error(connection, 'invalid-ticket');
      this.close(connection, 4401, 'Invalid ticket');
      return;
    }
    if (!this.connections.has(connection.id)) return;
    // Blocks that land while the list is read go into `blocked`, and the list is merged into it
    // in the same step that registers the person, so no event is lost (both directions).
    let listed: string[];
    try {
      listed = await this.videochat.blockedUserIds(userId);
    } catch (error) {
      this.logger.error(`Videochat block list failed: ${String(error)}`);
      this.close(connection, 1011, 'Try again');
      return;
    }
    if (!this.connections.has(connection.id)) return;
    connection.joining = undefined;
    for (const id of listed) blocked.add(id);
    if (connection.authTimer) clearTimeout(connection.authTimer);
    // One live connection per account: a new tab takes over.
    const previous = this.byUser.get(userId);
    if (previous) {
      this.error(previous, 'replaced');
      // The call it had is kept: this new socket may be the same person, back after a half-open
      // connection that nobody noticed (it resumes); anything else they start ends it.
      this.close(previous, 4409, 'Opened somewhere else', true);
    }
    connection.participant = {
      id: connection.id,
      userId,
      blocked,
      prefs: access.prefs,
      interests: access.publicProfile.interests,
      recent: this.recentOf(userId),
      ...(connection.media ? { media: connection.media } : {}),
    };
    connection.profile = access.publicProfile;
    this.byUser.set(userId, connection);
    this.statistics.markActive(userId);
    this.send(connection, { type: 'ready', refs: true });
    this.sendOnline(connection);
    // The ticket this socket came with carried TURN credentials: a page of the older path uses them.
    if (connection.media !== 'sfu') this.turnCredentialsSent += 1;
    this.startIceRefresh(connection);
  }

  /** Fresh TURN credentials for the person's new connections, every `ICE_REFRESH_MS`. */
  private startIceRefresh(connection: Connection): void {
    if (connection.iceTimer) clearInterval(connection.iceTimer);
    const timer = setInterval(() => this.sendIce(connection), ICE_REFRESH_MS);
    timer.unref();
    connection.iceTimer = timer;
  }

  /**
   * TURN credentials handed to sockets of the older relay path since this process started: the ones
   * of the ticket each one came with, and the refreshes sent later (a page that announces the media
   * server has no use for them, and is not counted). The removal of that path waits for it to
   * stay flat. Only the count is kept, never who.
   */
  private turnCredentialsSent = 0;

  private sendIce(connection: Connection): void {
    const userId = connection.participant?.userId;
    if (!userId || connection.detached || !this.connections.has(connection.id)) return;
    try {
      const ice = this.videochat.iceConfig(userId);
      this.send(connection, { type: 'ice', ...ice });
      if (connection.media !== 'sfu') this.turnCredentialsSent += 1;
    } catch (error) {
      this.logger.warn(`Videochat ICE refresh failed: ${String(error)}`);
    }
  }

  private clearSearchTimer(connection: Connection): void {
    if (connection.searchTimer) clearTimeout(connection.searchTimer);
    connection.searchTimer = undefined;
  }

  /**
   * A search that follows a pairing the person ended, however they asked for it (`next`, or `leave`
   * and `join`). Each one takes from the same limiter; past it the search is not refused but starts
   * after a short wait, so a modified client cannot open a room and show a stranger every few ms.
   */
  private searchAfterPairing(connection: Connection): void {
    connection.leftPairing = false;
    if (connection.limits.next.take()) {
      this.clearSearchTimer(connection);
      connection.mediaErrorSent = false;
      this.join(connection);
      return;
    }
    if (connection.searchTimer) return;
    const timer = setTimeout(() => {
      connection.searchTimer = undefined;
      if (!this.connections.has(connection.id) || !connection.participant) return;
      if (this.matchmaker.partnerOf(connection.id) || this.matchmaker.isWaiting(connection.id))
        return;
      if (connection.ring || connection.group || connection.detached) return;
      connection.mediaErrorSent = false;
      this.join(connection);
    }, SEARCH_WAIT_MS);
    timer.unref();
    connection.searchTimer = timer;
  }

  private join(connection: Connection): void {
    const me = connection.participant as Participant;
    // A widened search lasts one wait.
    me.widened = false;
    connection.waitingSent = undefined;
    connection.searchingSince ??= Date.now();
    const result = this.matchmaker.join(me);
    if (connection.waitTimer) clearTimeout(connection.waitTimer);
    if (result.status === 'waiting') {
      this.sendWaiting(connection, this.matchmaker.waitingIn(me.media) - 1);
      if (this.push.enabled) {
        connection.waitTimer = setTimeout(() => this.waitedAlone(connection), PUSH_WAIT_MS);
        connection.waitTimer.unref();
      }
      return;
    }
    const partner = this.connections.get(result.partner.id);
    if (!partner) {
      // Can't happen (closed sockets leave the queue), but never leave someone hanging.
      this.matchmaker.remove(connection.id);
      this.join(connection);
      return;
    }
    // The newcomer makes the WebRTC offer.
    this.startCall(connection, partner);
  }

  /**
   * Puts two connections in a call; `initiator` makes the WebRTC offer. On the SFU path the call
   * is made in two steps (`startSfuCall`); `contact` is the ring a contact call comes from.
   */
  private startCall(
    initiator: Connection,
    other: Connection,
    contact?: { ringId: string; calleeWasWaiting: boolean },
  ): void {
    if (initiator.media === 'sfu') return this.startSfuCall(initiator, other, contact);
    const now = Date.now();
    const waits = [initiator, other].flatMap((c) =>
      c.searchingSince === undefined ? [] : [now - c.searchingSince],
    );
    const call: CallLog = {
      id: randomUUID(),
      initiatorId: initiator.participant?.userId,
      lines: [],
      startedAt: now,
      waitedMs: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null,
    };
    for (const connection of [initiator, other]) {
      connection.searchingSince = undefined;
      connection.call = call;
      connection.waitingSent = undefined;
      if (connection.participant) connection.participant.widened = false;
      if (connection.waitTimer) clearTimeout(connection.waitTimer);
    }
    if (initiator.participant && other.participant) {
      this.remember(initiator.participant.userId, other.participant.userId);
      this.remember(other.participant.userId, initiator.participant.userId);
    }
    this.send(initiator, {
      type: 'matched',
      initiator: true,
      partner: this.partnerProfile(other),
      ref: this.openRef(initiator, other, call),
      resume: this.issueToken(initiator),
    });
    this.send(other, {
      type: 'matched',
      initiator: false,
      partner: this.partnerProfile(initiator),
      ref: this.openRef(other, initiator, call),
      resume: this.issueToken(other),
    });
    this.startReissue(initiator);
    this.startReissue(other);
  }

  /** A new reference for the call of connection with partner; old ones are pruned. */
  private openRef(connection: Connection, partner: Connection, call: CallLog): string {
    return this.addRef(
      connection,
      partner.participant?.userId ?? '',
      call,
      undefined,
      true,
      randomUUID(),
      partner.profile?.nickname ?? null,
    );
  }

  private addRef(
    connection: Connection,
    userId: string,
    call: CallLog,
    endedAt: number | undefined,
    current: boolean,
    ref: string = randomUUID(),
    nickname: string | null = null,
  ): string {
    const now = Date.now();
    for (const [known, entry] of connection.refs) {
      if (entry.endedAt !== undefined && now - entry.endedAt >= REPORT_WINDOW_MS) {
        connection.refs.delete(known);
      }
    }
    while (connection.refs.size >= MAX_REFS) {
      const oldest = connection.refs.keys().next().value as string;
      connection.refs.delete(oldest);
    }
    connection.refs.set(ref, { userId, call, endedAt, nickname });
    if (current) connection.callRef = ref;
    return ref;
  }

  /** The call of connection is over: its reference runs out 5 minutes from now. */
  private closeRef(connection: Connection): void {
    const entry = connection.callRef ? connection.refs.get(connection.callRef) : undefined;
    if (entry) entry.endedAt = Date.now();
    connection.callRef = undefined;
  }

  /** Tells someone waiting how things stand, when that changed. */
  private sendWaiting(connection: Connection, others: number): void {
    const me = connection.participant;
    const message = {
      type: 'waiting' as const,
      others,
      filtered: hasFilters(me?.prefs),
      widened: me?.widened === true,
    };
    const key = JSON.stringify(message);
    if (connection.waitingSent === key) return;
    connection.waitingSent = key;
    this.send(connection, message);
  }

  /** Notes that `userId` met `partnerId` (the newest 20 in 24 hours are kept). */
  private remember(userId: string, partnerId: string, now: number = Date.now()): void {
    const met = this.recentPartners.get(userId) ?? new Map<string, number>();
    met.delete(partnerId);
    met.set(partnerId, now);
    for (const [id, at] of met) {
      if (met.size <= RECENT_MAX && at > now - RECENT_MS) break;
      met.delete(id);
    }
    this.recentPartners.set(userId, met);
  }

  /** Whom an account met in the last 24 hours, as the matchmaker reads it. */
  private recentOf(userId: string): { has(partnerId: string): boolean } {
    return {
      has: (partnerId) => {
        const at = this.recentPartners.get(userId)?.get(partnerId);
        return at !== undefined && at > Date.now() - RECENT_MS;
      },
    };
  }

  /** Forgets accounts whose last meeting is over 24 hours old. */
  private forgetOldPartners(now: number = Date.now()): void {
    for (const [userId, met] of this.recentPartners) {
      const newest = [...met.values()].at(-1) ?? 0;
      if (newest <= now - RECENT_MS) this.recentPartners.delete(userId);
    }
  }

  /**
   * Pairs people left waiting who may meet now (two who just skipped each other, once the
   * cooldown runs out) and tells everyone still waiting how many others wait but don't fit.
   */
  private rematch(now: number = Date.now()): void {
    for (const [older, newer] of this.matchmaker.pairWaiting(now)) {
      const a = this.connections.get(older.id);
      const b = this.connections.get(newer.id);
      if (!a || !b) {
        // Can't happen (closed sockets leave the queue): put whoever is left back.
        this.matchmaker.remove(older.id);
        if (a) this.join(a);
        if (b) this.join(b);
        continue;
      }
      this.startCall(b, a);
    }
    for (const participant of this.matchmaker.waiting) {
      const connection = this.connections.get(participant.id);
      if (connection)
        this.sendWaiting(connection, this.matchmaker.waitingIn(participant.media) - 1);
    }
    // People not in a call or a group see how many are online, when it changed.
    for (const connection of this.byUser.values()) {
      if (!connection.group && !this.matchmaker.partnerOf(connection.id))
        this.sendOnline(connection);
    }
  }

  private sendOnline(connection: Connection): void {
    const count = this.byUser.size;
    if (connection.onlineSent === count) return;
    connection.onlineSent = count;
    this.send(connection, { type: 'online', count });
  }

  /** Peak time alerts (Web Push), when it is peak time now. */
  private checkPeak(): void {
    if (!this.push.enabled) return;
    void this.push.peakTime(this.byUser.size, [...this.byUser.keys()]).catch((error: unknown) => {
      this.logger.error(`Videochat peak time alerts failed: ${String(error)}`);
    });
  }

  /** Still waiting, and nobody else is: tell people who asked to know (Web Push). */
  private waitedAlone(connection: Connection): void {
    const me = connection.participant;
    if (!me || !this.matchmaker.isWaiting(connection.id) || this.matchmaker.waitingIn(me.media) > 1)
      return;
    void this.push
      .someoneWaiting(
        { userId: me.userId, blocked: me.blocked, prefs: me.prefs },
        this.byUser.keys(),
      )
      .catch((error: unknown) => {
        this.logger.error(`Videochat notifications failed: ${String(error)}`);
      });
  }

  /** Ends the connection's call, if any: the partner is told and both remember it. */
  private endCall(connection: Connection): void {
    const partnerParticipant = this.matchmaker.remove(connection.id);
    if (!partnerParticipant) return;
    const partner = this.connections.get(partnerParticipant.id);
    const now = Date.now();
    const me = connection.participant as Participant;
    // A pairing whose `matched` was never sent: nobody saw it, so nobody is told it ended.
    if (connection.call?.media?.state === 'pending') {
      this.cancelPending(connection, partner, connection.call);
      return;
    }
    const call = connection.call ?? { lines: [] };
    me.lastPartner = { userId: partnerParticipant.userId, until: now + REMATCH_COOLDOWN_MS };
    partnerParticipant.lastPartner = { userId: me.userId, until: now + REMATCH_COOLDOWN_MS };
    connection.last = {
      userId: partnerParticipant.userId,
      call,
      endedAt: now,
      nickname: partner?.profile?.nickname ?? null,
    };
    connection.call = undefined;
    this.closeRef(connection);
    this.stopReissue(connection);
    if (call.startedAt !== undefined) {
      this.statistics.logCall(call.startedAt, now, call.waitedMs ?? null);
      this.statistics.countCall(call.startedAt, now, me.userId, partnerParticipant.userId);
    }
    if (partner) {
      partner.last = {
        userId: me.userId,
        call,
        endedAt: now,
        nickname: connection.profile?.nickname ?? null,
      };
      partner.call = undefined;
      this.closeRef(partner);
      this.stopReissue(partner);
      this.send(partner, { type: 'partner-left' });
      // The partner was only being kept (its socket is closed): the call is over for good.
      if (partner.detached) this.disconnected(partner);
    }
    this.closePair(call);
  }

  /**
   * The person of the current call, or of the one that just ended. With a `ref` exactly the
   * person of that call, while it lasts, and nobody else (without one, as before).
   */
  private target(
    connection: Connection,
    ref?: string,
  ): { userId: string; call: CallLog; ref?: string; nickname?: string | null } | undefined {
    if (ref !== undefined) {
      // One memory of who a reference names: the calls, then the group members who left.
      const entry = connection.refs.get(ref) ?? connection.former.get(ref);
      if (!entry) return undefined;
      if (entry.endedAt !== undefined && Date.now() - entry.endedAt >= REPORT_WINDOW_MS) {
        return undefined;
      }
      return { userId: entry.userId, call: entry.call, ref, nickname: entry.nickname ?? null };
    }
    const partner = this.matchmaker.partnerOf(connection.id);
    if (partner && connection.call?.media?.state !== 'pending') {
      return {
        userId: partner.userId,
        call: connection.call ?? { lines: [] },
        nickname: this.connections.get(partner.id)?.profile?.nickname ?? null,
      };
    }
    if (connection.last && Date.now() - connection.last.endedAt < REPORT_WINDOW_MS) {
      return connection.last;
    }
    return undefined;
  }

  private async report(
    connection: Connection,
    reason: ReportReason,
    details: string | undefined,
    ref?: string,
  ): Promise<void> {
    const me = connection.participant as Participant;
    const target = this.target(connection, ref);
    if (!target) return this.error(connection, ref ? 'target-gone' : 'no-partner', ref);
    const transcript: TranscriptLine[] = target.call.lines.map((line) => ({
      from: line.userId === me.userId ? 'reporter' : 'reported',
      text: line.text,
      at: line.at,
    }));
    const earlier = ref !== undefined && ref !== connection.callRef;
    await this.once(connection, `report:${target.userId}:${reason}`, async () => {
      // Someone you report is also someone you don't want to see again.
      const blocked = await this.applyBlock(connection, target.userId, earlier, target.nickname);
      const stored = await this.storeReport({
        reporterId: me.userId,
        reportedId: target.userId,
        reason,
        details,
        transcript,
      });
      this.finishReport(connection, blocked, stored, target, ref);
    });
  }

  /** Runs one write at a time per kind and person: a second press meanwhile does nothing. */
  private async once(
    connection: Connection,
    key: string,
    work: () => Promise<void>,
  ): Promise<void> {
    if (connection.writing.has(key)) return;
    connection.writing.add(key);
    try {
      await work();
    } finally {
      connection.writing.delete(key);
    }
  }

  /**
   * The report is made even when the block's write failed; a failure here is never silent. The
   * service stores the report and then suspends, so a failure may come after it was stored.
   */
  private async storeReport(report: Parameters<VideochatService['report']>[0]): Promise<boolean> {
    try {
      await this.videochat.report(report);
      return true;
    } catch (error) {
      this.logger.error(`Videochat report failed: ${String(error)}`);
      return false;
    }
  }

  /** The one ending of a report: what the person is told depends on what was stored. */
  private finishReport(
    connection: Connection,
    blocked: boolean,
    stored: boolean,
    retry: Retry,
    ref?: string,
  ): void {
    if (blocked && stored)
      return this.finishBlock(connection, { type: 'reported' }, undefined, ref);
    const code = stored ? 'report-block-failed' : 'report-failed';
    this.finishBlock(connection, { type: 'error', code }, retry, ref);
  }

  private async block(connection: Connection, ref?: string): Promise<void> {
    const target = this.target(connection, ref);
    if (!target) return this.error(connection, ref ? 'target-gone' : 'no-partner', ref);
    const earlier = ref !== undefined && ref !== connection.callRef;
    await this.once(connection, `block:${target.userId}`, async () => {
      const blocked = await this.applyBlock(connection, target.userId, earlier, target.nickname);
      if (blocked) this.finishBlock(connection, { type: 'blocked' }, undefined, ref);
      else this.finishBlock(connection, { type: 'error', code: 'block-failed' }, target, ref);
    });
  }

  /**
   * Blocks in memory first: from here on nothing pairs, calls or invites the two, whatever the
   * write takes. The caller tells the blocker; the other side hears what a call ending says.
   * The write is tried twice; if it still fails the two stay separated until both have
   * reconnected, and the caller says so. Returns whether it was written.
   */
  private async applyBlock(
    connection: Connection,
    blockedUserId: string,
    earlier = false,
    shownName: string | null = null,
  ): Promise<boolean> {
    const me = connection.participant as Participant;
    this.addBlock(me.userId, blockedUserId);
    const ended = this.separate(connection, this.liveOrGhost(blockedUserId), false);
    // A press about an earlier call that ended the one going on (the same person met again):
    // the room does not expect it, so it is told what it understands.
    if (earlier && ended.call) this.send(connection, { type: 'partner-left' });
    if (earlier && ended.group) this.send(connection, { type: 'blocked' });
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.videochat.block(me.userId, blockedUserId, shownName);
        return true;
      } catch (error) {
        if (error instanceof NotFoundException) {
          // An account that is gone: nothing to write and nothing to retry. The two are already
          // kept apart in memory.
          this.logger.debug(`Videochat block skipped, the account is gone: ${error.message}`);
          return true;
        }
        this.logger.error(`Videochat block failed (attempt ${attempt}): ${String(error)}`);
      }
    }
    return false;
  }

  /**
   * The one ending of a block or a report, whether it was saved or not. The client leaves a group
   * or searches again on `blocked` and `reported` and stops on the errors, so what the person
   * started meanwhile (Next, a ring, a group) ends first, and a ring is closed for them too.
   * After a failure `retry` is who a new Block or Report reaches (for 5 minutes): set last, once
   * what was started meanwhile has ended, so that a call begun during the write cannot replace it.
   * By reference (`ref`) none of that: the person was taken out at the press, and the answer
   * only names the call (a page that sends no reference gets the endings above, as before).
   */
  private finishBlock(
    connection: Connection,
    message: ServerMessage,
    retry?: Retry,
    ref?: string,
  ): void {
    if (ref) {
      // By reference the place of the person was decided at the press and the room mirrors it:
      // the answer ends nothing, and a failure keeps the reference alive for a retry.
      const known = connection.refs.get(ref);
      if (known && message.type === 'error') known.endedAt = Date.now();
      this.send(connection, { ...message, ref } as ServerMessage);
      return;
    }
    const ring = connection.ring;
    if (ring) {
      this.finishRing(ring, 'offline', connection);
      this.send(connection, { type: 'call-ended', callId: ring, reason: 'offline' });
    }
    this.endCall(connection);
    this.leaveGroup(connection, true);
    if (retry) {
      const now = Date.now();
      connection.last = {
        userId: retry.userId,
        call: retry.call,
        endedAt: now,
        nickname: retry.nickname ?? null,
      };
      const retryRef = this.addRef(
        connection,
        retry.userId,
        retry.call,
        now,
        false,
        randomUUID(),
        retry.nickname ?? null,
      );
      if (message.type === 'error') message = { ...message, ref: retryRef };
    }
    this.send(connection, message);
  }

  /** Records a block in every live socket of both accounts (also those still signing in). */
  private addBlock(blockerId: string, blockedId: string): void {
    for (const connection of this.connections.values()) {
      const side = connection.participant ?? connection.joining;
      if (side?.userId === blockerId) side.blocked.add(blockedId);
      else if (side?.userId === blockedId) side.blocked.add(blockerId);
    }
  }

  /** Whether either of two people blocked the other (the sets hold both directions). */
  private blockedBetween(connection: Connection, userId: string): boolean {
    const me = connection.participant;
    if (!me) return true;
    return me.blocked.has(userId) || !!this.byUser.get(userId)?.participant?.blocked.has(me.userId);
  }

  /**
   * Ends everything live between two people who blocked each other: their call, a ringing call,
   * invitations either way and a group they share (the blocker leaves it). `first` is the
   * blocker; they hear `blocked` when `tellFirst` and a call or a group ended (a ring ending sends
   * `call-ended` to both, which starts no search). The other side hears the usual messages and
   * never who blocked.
   */
  private separate(
    first: Connection,
    second: Connection | undefined,
    tellFirst: boolean,
  ): { call: boolean; group: boolean } {
    const a = first.participant;
    const b = second?.participant;
    const none = { call: false, group: false };
    if (!second || !a || !b) return none;
    let ended = false;
    let endedCall = false;
    let endedGroup = false;
    if (this.matchmaker.partnerOf(first.id)?.userId === b.userId) {
      this.endCall(first);
      ended = true;
      endedCall = true;
    }
    if (first.ring && first.ring === second.ring) {
      // `offline`: both stop (no search starts) and the texts name no block.
      this.finishRing(first.ring, 'offline');
    }
    for (const [from, to] of [
      [first, second],
      [second, first],
    ] as const) {
      const group = from.group;
      if (group && to.participant && group.invites.has(to.participant.userId)) {
        this.endInvite(group, to.participant.userId, 'blocked', undefined, a.userId);
      }
    }
    if (first.group && first.group === second.group) {
      this.leaveGroup(first, true);
      ended = true;
      endedGroup = true;
    }
    if (ended && tellFirst) this.send(first, { type: 'blocked' });
    return { call: endedCall, group: endedGroup };
  }

  // --- Mutual contacts ---------------------------------------------------------------------

  /** "I like them"; when it is mutual, both are told they are contacts now. */
  private async like(connection: Connection, ref?: string): Promise<void> {
    const me = connection.participant as Participant;
    const target = this.target(connection, ref);
    if (!target) return this.error(connection, ref ? 'target-gone' : 'no-partner');
    // A block between them is answered like any like (nothing is written, nobody hears of it),
    // so that a like cannot tell whether the other person blocked.
    if (this.blockedBetween(connection, target.userId)) {
      return this.send(connection, { type: 'liked', ref: target.ref });
    }
    const mutual = await this.videochat.like(me.userId, target.userId);
    // A block that landed during the write: the like is answered, "mutual" is not announced.
    if (this.blockedBetween(connection, target.userId)) {
      return this.send(connection, { type: 'liked', ref: target.ref });
    }
    this.send(connection, { type: 'liked', ref: target.ref });
    if (!mutual) return;
    const other = this.byUser.get(target.userId);
    this.send(connection, { type: 'mutual', nickname: other?.profile?.nickname ?? null });
    if (other) this.send(other, { type: 'mutual', nickname: connection.profile?.nickname ?? null });
  }

  /** Rings a mutual contact who is here and free. */
  private async call(connection: Connection, contactId: string): Promise<void> {
    const me = connection.participant as Participant;
    if (
      this.blockedBetween(connection, contactId) ||
      !(await this.videochat.areContacts(me.userId, contactId))
    ) {
      return this.error(connection, 'not-contact');
    }
    if (!this.connections.has(connection.id)) return;
    if (this.blockedBetween(connection, contactId)) return this.error(connection, 'not-contact');
    const other = this.byUser.get(contactId);
    const callId = randomUUID();
    if (!other?.participant) {
      void this.push.incomingCall(contactId, me.userId, 'call').catch(() => undefined);
      return this.send(connection, { type: 'call-ended', callId, reason: 'offline' });
    }
    if (this.isBusy(other)) {
      return this.send(connection, { type: 'call-ended', callId, reason: 'busy' });
    }
    // A call needs both pages on the same media path: the SFU caller is told to reload, and an
    // older page (which knows no such message) hears the contact is not there.
    const path = contactCallPath(pathOf(connection.media), pathOf(other.media));
    if (path === 'upgrade-caller') return this.error(connection, 'upgrade-required');
    if (path === 'older-caller') {
      return this.send(connection, { type: 'call-ended', callId, reason: 'offline' });
    }
    if (connection.ring) this.finishRing(connection.ring, 'cancelled', connection);
    this.leaveGroup(connection);
    // The caller leaves whatever they were in; the contact stops searching while it rings.
    this.endCall(connection);
    this.matchmaker.remove(connection.id);
    this.clearSearchTimer(connection);
    connection.searchingSince = undefined;
    if (connection.waitTimer) clearTimeout(connection.waitTimer);
    const toWasWaiting = this.matchmaker.isWaiting(other.id);
    this.matchmaker.remove(other.id);
    if (other.waitTimer) clearTimeout(other.waitTimer);
    const timer = setTimeout(() => this.finishRing(callId, 'timeout'), RING_MS);
    timer.unref();
    this.rings.set(callId, { id: callId, from: connection, to: other, timer, toWasWaiting });
    connection.ring = callId;
    other.ring = callId;
    // No country while it rings: ringing and cancelling must not show where someone is. It comes
    // with `matched` once the call connects.
    this.send(connection, {
      type: 'calling',
      callId,
      partner: { ...this.partnerProfile(other), connectedCountry: null },
    });
    this.send(other, { type: 'incoming', callId, partner: this.partnerProfile(connection) });
  }

  /** The contact accepts (the call starts; the caller makes the offer) or declines. */
  private answer(connection: Connection, callId: string, accept: boolean): void {
    const ring = this.rings.get(callId);
    if (!ring || ring.to !== connection) return;
    if (!accept) {
      this.finishRing(callId, 'declined', connection);
      // Declining while searching goes on searching.
      if (ring.toWasWaiting) this.join(connection);
      return;
    }
    if (this.blockedBetween(connection, ring.from.participant?.userId ?? '')) {
      this.finishRing(callId, 'offline');
      return;
    }
    this.clearRing(ring);
    this.leaveGroup(connection);
    this.leaveGroup(ring.from);
    const caller = ring.from.participant as Participant;
    const callee = connection.participant as Participant;
    connection.searchingSince = undefined;
    this.matchmaker.pair(caller, callee);
    this.startCall(ring.from, connection, { ringId: callId, calleeWasWaiting: ring.toWasWaiting });
  }

  /**
   * Ends a ringing call that won't start: both sides hear why. The contact searches again if
   * they were searching, unless they are the one who moved on.
   */
  private finishRing(callId: string, reason: CallEndReason, by?: Connection): void {
    const ring = this.rings.get(callId);
    if (!ring) return;
    this.clearRing(ring);
    for (const side of [ring.from, ring.to]) {
      if (side !== by || reason === 'declined')
        this.send(side, { type: 'call-ended', callId, reason });
    }
    if (
      ring.toWasWaiting &&
      by !== ring.to &&
      this.connections.has(ring.to.id) &&
      !this.matchmaker.partnerOf(ring.to.id)
    ) {
      this.join(ring.to);
    }
  }

  private clearRing(ring: Ring): void {
    clearTimeout(ring.timer);
    this.rings.delete(ring.id);
    ring.from.ring = undefined;
    ring.to.ring = undefined;
  }

  // --- Group calls ---------------------------------------------------------------------------

  private memberOf(connection: Connection): GroupMember {
    return { memberId: connection.id, profile: this.partnerProfile(connection) };
  }

  /** What a partner sees of this person: the profile and the country they connect from. */
  private partnerProfile(connection: Connection): PartnerProfile {
    return { ...(connection.profile ?? ANONYMOUS), connectedCountry: connection.connectedCountry };
  }

  /** Leaves 1:1 calls, rings and the queue (to start or join a group). */
  private leaveOneToOne(connection: Connection): void {
    if (connection.ring) this.finishRing(connection.ring, 'cancelled', connection);
    this.clearSearchTimer(connection);
    this.endCall(connection);
    this.matchmaker.remove(connection.id);
    connection.searchingSince = undefined;
    if (connection.waitTimer) clearTimeout(connection.waitTimer);
  }

  /** Whether `connection` and anyone in the group blocked each other (either way). */
  private blockedWith(group: Group, connection: Connection): boolean {
    const me = connection.participant;
    if (!me) return true;
    for (const member of group.members.values()) {
      const other = member.participant;
      if (!other) continue;
      if (me.blocked.has(other.userId) || other.blocked.has(me.userId)) return true;
    }
    return false;
  }

  /** Invites a mutual contact to my group; the first invitation starts the group. */
  private async groupInvite(connection: Connection, contactId: string): Promise<void> {
    const me = connection.participant as Participant;
    const contacts =
      !this.blockedBetween(connection, contactId) &&
      (await this.videochat.areContacts(me.userId, contactId));
    if (!this.connections.has(connection.id)) return;
    const known = contacts && !this.blockedBetween(connection, contactId);
    let other = this.byUser.get(contactId);
    const nickname = other?.profile?.nickname ?? null;
    if (known && this.otherPath(connection, other)) return;
    if (!known) {
      // Nothing about an account that is not a contact: no nickname.
      this.send(connection, {
        type: 'group-invite-ended',
        groupId: connection.group?.id ?? randomUUID(),
        nickname: null,
        reason: 'not-contact',
      });
      return;
    }
    let group = connection.group;
    if (!group) {
      const groupId = randomUUID();
      // On the SFU path the room, the creator's seat and their token come first: a group that
      // cannot have them is never made. Everything is looked at again after the awaits.
      let made: { room: string; access: MediaAccess } | undefined;
      if (connection.media === 'sfu') {
        const opened = await this.openGroupRoom(connection, groupId);
        if (typeof opened === 'string') {
          if (opened === 'full') {
            return this.send(connection, {
              type: 'group-invite-ended',
              groupId,
              nickname,
              reason: 'busy',
            });
          }
          return this.error(connection, 'media-unavailable');
        }
        made = opened;
        if (
          !this.connections.has(connection.id) ||
          connection.group ||
          this.blockedBetween(connection, contactId)
        ) {
          // Somebody else's invitation made the group meanwhile, or this person is gone or blocked.
          if (!this.shuttingDown) this.later(this.media.close(made.room));
          if (!this.connections.has(connection.id)) return;
          if (!connection.group) return this.error(connection, 'not-contact');
          made = undefined;
        }
      }
      group = connection.group;
      if (!group) {
        this.leaveOneToOne(connection);
        group = {
          id: groupId,
          members: new Map([[connection.id, connection]]),
          invites: new Map(),
          lines: [],
          ...(made ? { media: { room: made.room, lastEventAt: new Map<string, number>() } } : {}),
        };
        this.groups.set(group.id, group);
        connection.group = group;
        this.send(connection, {
          type: 'group',
          groupId: group.id,
          self: connection.id,
          members: [],
          resume: this.issueToken(connection),
          ...(made ? { media: made.access } : {}),
        });
        this.sendGroupState(group);
        this.startReissue(connection);
      }
    }
    // The group may have been made across awaits: the contact's socket (it may have been replaced
    // or gone), its path and the blocks are read again before anything is decided on them.
    if (!this.connections.has(connection.id)) return;
    other = this.byUser.get(contactId);
    if (this.blockedBetween(connection, contactId)) {
      return this.send(connection, {
        type: 'group-invite-ended',
        groupId: group.id,
        nickname: null,
        reason: 'not-contact',
      });
    }
    if (this.otherPath(connection, other)) return;
    const fail = (reason: GroupInviteEndReason) =>
      this.send(connection, {
        type: 'group-invite-ended',
        groupId: (group as Group).id,
        nickname,
        reason,
      });
    if (group.invites.has(contactId) || other?.group === group) return;
    if (!other?.participant) {
      const blockedByMember = [...group.members.values()].some((member) =>
        member.participant?.blocked.has(contactId),
      );
      if (!blockedByMember) {
        void this.push
          .incomingCall(contactId, (connection.participant as Participant).userId, 'group')
          .catch(() => undefined);
      }
      return fail('offline');
    }
    if (group.members.size + group.invites.size >= GROUP_MAX) return fail('full');
    if (this.isBusy(other)) return fail('busy');
    // A member blocked them: it looks like an invitation nobody answered (they hear nothing).
    const silent = this.blockedWith(group, other);
    const groupId = group.id;
    const timer = setTimeout(() => {
      const current = this.groups.get(groupId);
      if (current) this.endInvite(current, contactId, 'timeout');
    }, GROUP_INVITE_MS);
    timer.unref();
    group.invites.set(contactId, { from: connection, to: other, timer, silent });
    other.groupInvites.add(groupId);
    if (silent) return;
    this.send(other, {
      type: 'group-invited',
      groupId,
      from: this.partnerProfile(connection),
      size: group.members.size,
    });
  }

  /**
   * The group is its creator's path: somebody on the other one cannot join it. The creator on the
   * SFU path is told to reload; an older page knows no such code and hears `offline`. True when
   * the invitation stops here.
   */
  private otherPath(connection: Connection, other: Connection | undefined): boolean {
    if (!other?.participant || groupInviteFits(pathOf(connection.media), pathOf(other.media))) {
      return false;
    }
    if (connection.media === 'sfu') {
      this.error(connection, 'upgrade-required');
    } else {
      this.send(connection, {
        type: 'group-invite-ended',
        groupId: connection.group?.id ?? randomUUID(),
        nickname: null,
        reason: 'offline',
      });
    }
    return true;
  }

  /** Ends an invitation that won't be used: both sides hear why (but whoever ended it). */
  private endInvite(
    group: Group,
    userId: string,
    reason: GroupInviteEndReason,
    by?: Connection,
    blockerUserId?: string,
  ): void {
    const invite = group.invites.get(userId);
    if (!invite) return;
    clearTimeout(invite.timer);
    group.invites.delete(userId);
    invite.to.groupInvites.delete(group.id);
    // Only the blocker is told `blocked`: for everyone else the invitation just ends.
    const seen = (side: Connection, instead: GroupInviteEndReason) =>
      blockerUserId !== undefined && side.participant?.userId !== blockerUserId ? instead : reason;
    if (invite.from !== by && this.connections.has(invite.from.id)) {
      this.send(invite.from, {
        type: 'group-invite-ended',
        groupId: group.id,
        nickname: invite.to.profile?.nickname ?? null,
        reason: seen(invite.from, 'declined'),
      });
    }
    if (invite.to !== by && !invite.silent) {
      this.send(invite.to, {
        type: 'group-invite-ended',
        groupId: group.id,
        nickname: invite.from.profile?.nickname ?? null,
        reason: seen(invite.to, 'gone'),
      });
    }
  }

  /** The invited person joins the group (and makes an offer to each member) or declines. */
  private groupAnswer(connection: Connection, groupId: string, accept: boolean): void {
    const me = connection.participant as Participant;
    const group = this.groups.get(groupId);
    const invite = group?.invites.get(me.userId);
    if (!group || !invite || invite.to !== connection || invite.silent) {
      if (accept) {
        this.send(connection, {
          type: 'group-invite-ended',
          groupId,
          nickname: null,
          reason: 'gone',
        });
      }
      return;
    }
    if (!accept) return this.endInvite(group, me.userId, 'declined', connection);
    if (this.blockedWith(group, connection))
      return this.endInvite(group, me.userId, 'declined', undefined, '');
    if (group.members.size >= GROUP_MAX) return this.endInvite(group, me.userId, 'full');
    if (group.media) {
      // The seat and the token first, then everything is looked at again (see `joinGroupRoom`).
      if (connection.answering) return;
      connection.answering = true;
      this.later(
        this.joinGroupRoom(connection, group, invite).finally(() => {
          connection.answering = false;
        }),
      );
      return;
    }
    this.commitGroupJoin(connection, group, invite);
  }

  /** The invited person is in the group: the others are told, and they get the group. */
  private commitGroupJoin(
    connection: Connection,
    group: Group,
    invite: GroupInvite,
    access?: MediaAccess,
  ): void {
    const me = connection.participant as Participant;
    clearTimeout(invite.timer);
    group.invites.delete(me.userId);
    connection.groupInvites.delete(group.id);
    this.leaveGroup(connection);
    this.leaveOneToOne(connection);
    const members = [...group.members.values()].map((member) => this.memberOf(member));
    for (const member of group.members.values()) {
      this.send(member, { type: 'group-joined', member: this.memberOf(connection) });
    }
    group.members.set(connection.id, connection);
    connection.group = group;
    this.send(connection, {
      type: 'group',
      groupId: group.id,
      self: connection.id,
      members,
      resume: this.issueToken(connection),
      ...(access ? { media: access } : {}),
    });
    this.sendGroupState(group);
    this.startReissue(connection);
  }

  /** Leaves the group; the others are told. An empty group ends with its invitations. */
  private leaveGroup(connection: Connection, forced = false): void {
    const group = connection.group;
    if (!group) return;
    group.members.delete(connection.id);
    connection.group = undefined;
    connection.onlineSent = undefined;
    this.stopReissue(connection);
    const userId = connection.participant?.userId;
    if (group.media && userId) {
      this.removeFromGroupRoom(group.media.room, userId, forced || connection.forcedOut === true);
    }
    for (const member of group.members.values()) {
      this.send(member, { type: 'group-left', memberId: connection.id });
      this.forgetLater(member, connection, group);
      this.forgetLater(connection, member, group);
    }
    if (group.members.size === 0) {
      for (const invitedId of group.invites.keys()) this.endInvite(group, invitedId, 'gone');
      this.groups.delete(group.id);
      if (group.media && !this.shuttingDown) this.later(this.media.close(group.media.room));
    } else {
      this.sendGroupState(group);
    }
  }

  /** `holder` can still report or block `gone` for 5 minutes after one of them left. */
  private forgetLater(holder: Connection, gone: Connection, group: Group): void {
    const userId = gone.participant?.userId;
    const holderId = holder.participant?.userId;
    if (!userId || !holderId) return;
    const now = Date.now();
    for (const [id, entry] of holder.former) {
      if (now - entry.endedAt >= REPORT_WINDOW_MS) holder.former.delete(id);
    }
    while (holder.former.size >= MAX_REFS) {
      holder.former.delete(holder.former.keys().next().value as string);
    }
    // The lines as they are at parting: later messages of the group are not this person's.
    holder.former.set(gone.id, {
      userId,
      call: this.groupCall(group, holderId, userId),
      group,
      endedAt: now,
      nickname: gone.profile?.nickname ?? null,
    });
  }

  /** A member of my group, or one who left it less than 5 minutes ago (never myself). */
  private groupTarget(
    connection: Connection,
    memberId: string,
  ): { userId: string; call: CallLog; group: Group; nickname: string | null } | undefined {
    const target = connection.group?.members.get(memberId);
    const mine = connection.participant?.userId;
    if (target && connection.group) {
      return target === connection || !target.participant || !mine
        ? undefined
        : {
            userId: target.participant.userId,
            call: this.groupCall(connection.group, mine, target.participant.userId),
            group: connection.group,
            nickname: target.profile?.nickname ?? null,
          };
    }
    const former = connection.former.get(memberId);
    if (!former || Date.now() - former.endedAt >= REPORT_WINDOW_MS) return undefined;
    return {
      userId: former.userId,
      call: former.call,
      group: former.group,
      nickname: former.nickname ?? null,
    };
  }

  /** Reports a member: the reporter leaves the group and blocks them; the report keeps both
   * people's last group messages. */
  private async groupReport(
    connection: Connection,
    memberId: string,
    reason: ReportReason,
    details: string | undefined,
    ref?: string,
  ): Promise<void> {
    const me = connection.participant as Participant;
    const resolved = this.groupTarget(connection, memberId);
    if (!resolved) return this.error(connection, 'not-in-group', ref);
    const { userId: targetId, call, group, nickname } = resolved;
    if (ref && !this.registerRef(connection, ref, targetId, call, nickname)) {
      return this.error(connection, 'target-gone', ref);
    }
    const transcript: TranscriptLine[] = call.lines.map((line) => ({
      from: line.userId === me.userId ? 'reporter' : 'reported',
      text: line.text,
      at: line.at,
    }));
    // Out of the group, Block and Report still reach this person for 5 minutes after a failure.
    const retry = { userId: targetId, call, nickname };
    // Out of the group the person is about (one they left in the meantime is another matter:
    // a press about somebody who is not here moves nobody).
    if (connection.group === group) this.leaveGroup(connection, true);
    await this.once(connection, `report:${targetId}:${reason}`, async () => {
      const blocked = await this.applyBlock(connection, targetId, false, nickname);
      const stored = await this.storeReport({
        reporterId: me.userId,
        reportedId: targetId,
        reason,
        details,
        transcript,
      });
      this.finishReport(connection, blocked, stored, retry, ref);
    });
  }

  /** What a group kept of two people's messages, as a call's log for a later report. */
  private groupCall(group: Group, userId: string, otherId: string): CallLog {
    const lines = group.lines.filter((line) => line.userId === userId || line.userId === otherId);
    return { lines: lines.slice(-TRANSCRIPT_LINES) };
  }

  private async groupBlock(connection: Connection, memberId: string, ref?: string): Promise<void> {
    const resolved = this.groupTarget(connection, memberId);
    if (!resolved) return this.error(connection, 'not-in-group', ref);
    const { userId: targetId, call, group, nickname } = resolved;
    if (ref && !this.registerRef(connection, ref, targetId, call, nickname)) {
      return this.error(connection, 'target-gone', ref);
    }
    const retry = { userId: targetId, call, nickname };
    if (connection.group === group) this.leaveGroup(connection, true);
    await this.once(connection, `block:${targetId}`, async () => {
      const blocked = await this.applyBlock(connection, targetId, false, nickname);
      if (blocked) this.finishBlock(connection, { type: 'blocked' }, undefined, ref);
      else this.finishBlock(connection, { type: 'error', code: 'block-failed' }, retry, ref);
    });
  }

  /**
   * Registers a member's own id as the reference of that person for this connection. One that is
   * already taken is never pointed at someone else.
   */
  private registerRef(
    connection: Connection,
    ref: string,
    userId: string,
    call: CallLog,
    nickname: string | null,
  ): boolean {
    const known = connection.refs.get(ref);
    if (known) return known.userId === userId;
    this.addRef(connection, userId, call, Date.now(), false, ref, nickname);
    return true;
  }

  /** My contacts and whether each one can be invited to my group now. */
  private async groupContacts(connection: Connection): Promise<void> {
    const me = connection.participant as Participant;
    const { items } = await this.videochat.contacts(me.userId, () => ({
      online: false,
      busy: false,
    }));
    const group = connection.group;
    const status = (contactId: string): GroupContact['status'] => {
      const other = this.byUser.get(contactId);
      if (!other?.participant) return 'offline';
      if (group && other.group === group) return 'in-group';
      if (group?.invites.has(contactId)) return 'invited';
      return this.isBusy(other) ? 'busy' : 'free';
    };
    this.send(connection, {
      type: 'group-contacts',
      items: items
        .filter((item) => !me.blocked.has(item.contactId))
        .map((item) => ({
          contactId: item.contactId,
          nickname: item.nickname,
          status: status(item.contactId),
        })),
    });
  }

  /**
   * Two people now blocked (in any of the 18+ apps): they never meet again, and a
   * call, a ringing call or a group invitation between them ends.
   */
  private blockedElsewhere(a: string, b: string): void {
    this.addBlock(a, b);
    const first = this.liveOrGhost(a);
    if (first) this.separate(first, this.liveOrGhost(b), true);
  }

  private suspended(userId: string): void {
    for (const connection of this.connections.values()) {
      if ((connection.participant ?? connection.joining)?.userId !== userId) continue;
      this.send(connection, { type: 'suspended' });
      connection.forcedOut = true;
      this.close(connection, 4403, 'Suspended');
    }
  }

  // --- Resume after a lost socket -------------------------------------------------------------

  private resumeKey(): Buffer {
    this.key ??= resumeKey(this.config.jwtAccessSecret);
    return this.key;
  }

  /** A resume token for the call or the group this connection is in (and remembers its nonce). */
  private issueToken(connection: Connection): string {
    const me = connection.participant as Participant;
    const pair = this.matchmaker.partnerOf(connection.id);
    const call = connection.call;
    const claim: Omit<ResumeClaim, 'e' | 'n'> =
      pair && call?.id
        ? { c: call.id, m: me.userId, p: pair.userId, i: call.initiatorId === me.userId, g: false }
        : { c: connection.group?.id ?? '', m: me.userId, p: '', i: false, g: true };
    if (call?.media || connection.group?.media) claim.s = true;
    const nonce = newNonce();
    connection.resume.nonces.push(nonce);
    if (connection.resume.nonces.length > NONCES_KEPT) connection.resume.nonces.shift();
    return sealResume(this.resumeKey(), {
      ...claim,
      e: Date.now() + RESUME_TOKEN_TTL_MS,
      n: nonce,
    });
  }

  /** A new token every `RESUME_REISSUE_MS` while the call or the group lasts. */
  private startReissue(connection: Connection): void {
    if (connection.resume.timer) clearInterval(connection.resume.timer);
    const timer = setInterval(() => {
      if (connection.detached || !this.connections.has(connection.id)) return;
      if (!connection.call && !connection.group) return;
      this.send(connection, { type: 'resume-token', token: this.issueToken(connection) });
    }, RESUME_REISSUE_MS);
    timer.unref();
    connection.resume.timer = timer;
  }

  private stopReissue(connection: Connection): void {
    if (connection.resume.timer) clearInterval(connection.resume.timer);
    connection.resume.timer = undefined;
    connection.resume.nonces = [];
  }

  private dropRestoring(connection: Connection): void {
    for (const [callId, slot] of this.restoring) {
      if (slot.connection !== connection) continue;
      clearTimeout(slot.timer);
      this.restoring.delete(callId);
    }
  }

  /**
   * The new socket of a person asks for its call or group back. Every failure answers the same
   * `resume-gone` (nothing says which check failed), and only a token issued to this very account
   * counts.
   */
  private resume(connection: Connection, token: string): void {
    const me = connection.participant as Participant;
    const claim = openResume(this.resumeKey(), token);
    const gone = () => this.send(connection, { type: 'resume-gone' });
    if (!claim || claim.m !== me.userId) return gone();
    // A call is taken back on the path it was made on.
    if ((claim.s === true) !== (connection.media === 'sfu')) return gone();
    if (this.isBusy(connection) || this.matchmaker.isWaiting(connection.id)) return gone();
    const ghost = this.ghosts.get(me.userId);
    if (ghost) return this.takeBack(connection, ghost, claim);
    // No ghost: only a call that the API's own restart interrupted can come back, in its first
    // seconds, when both people return.
    if (claim.g) return gone();
    this.restore(connection, claim);
  }

  /** The kept call or group member goes to the new socket (same member id, same pairing). */
  private takeBack(connection: Connection, ghost: Connection, claim: ResumeClaim): void {
    const me = connection.participant as Participant;
    const gone = () => this.send(connection, { type: 'resume-gone' });
    const kind = ghost.detached?.kind;
    const callId = kind === 'group' ? ghost.group?.id : ghost.call?.id;
    // A token of another call, or one already used: this detach stays as it is.
    if (!kind || claim.c !== callId || claim.g !== (kind === 'group')) return gone();
    if (!ghost.resume.nonces.includes(claim.n)) return gone();
    const pair = kind === 'call' ? this.matchmaker.partnerOf(ghost.id) : undefined;
    const partner = pair ? this.connections.get(pair.id) : undefined;
    const group = kind === 'group' ? ghost.group : undefined;
    // Standing and blocks are checked again: what happened while the socket was down counts.
    const unusable =
      kind === 'call'
        ? !pair ||
          !partner ||
          me.blocked.has(pair.userId) ||
          ghost.participant?.blocked.has(pair.userId) ||
          pair.blocked.has(me.userId)
        : !group || !group.members.has(ghost.id) || this.blockedWith(group, connection);
    if (unusable) {
      // Ends as a hang-up would have: the partner (or the group) is told.
      this.disconnected(ghost);
      return gone();
    }
    if (ghost.detached) clearTimeout(ghost.detached.timer);
    ghost.detached = undefined;
    this.ghosts.delete(me.userId);
    // The new socket becomes the connection: same id, same participant in the pairing.
    const kept = ghost.participant as Participant;
    for (const id of me.blocked) kept.blocked.add(id);
    kept.prefs = me.prefs;
    kept.interests = me.interests;
    kept.recent = me.recent;
    this.connections.delete(connection.id);
    connection.id = ghost.id;
    connection.participant = kept;
    connection.profile = ghost.profile;
    connection.call = ghost.call;
    connection.callRef = ghost.callRef;
    connection.refs = ghost.refs;
    connection.last = ghost.last;
    connection.former = ghost.former;
    connection.group = ghost.group;
    connection.groupInvites = ghost.groupInvites;
    this.connections.set(connection.id, connection);
    if (group) {
      group.members.set(connection.id, connection);
      for (const invite of group.invites.values()) {
        if (invite.from === ghost) invite.from = connection;
        if (invite.to === ghost) invite.to = connection;
      }
    }
    const resume = this.issueToken(connection);
    this.startReissue(connection);
    if (kind === 'call' && partner) {
      // Said in the same message when the partner is still away, so the client never acts on
      // the call being back before it knows the partner is not.
      if (partner.detached) {
        this.send(connection, {
          type: 'resumed',
          ref: connection.callRef,
          resume,
          partnerAway: true,
        });
        this.send(connection, { type: 'partner-reconnecting' });
      } else {
        this.send(connection, { type: 'resumed', ref: connection.callRef, resume });
        this.send(partner, { type: 'partner-back' });
      }
      this.sendIce(connection);
      return;
    }
    this.send(connection, { type: 'resumed', resume });
    // Who joined or left while the socket was down is not known to the page: on the SFU path it is
    // told who is here now (profiles and identities), so it can name, report and block them.
    if (group?.media) {
      this.send(connection, {
        type: 'group-roster',
        groupId: group.id,
        self: connection.id,
        members: [...group.members.values()]
          .filter((member) => member !== connection)
          .map((member) => this.memberOf(member)),
      });
      this.sendGroupState(group, connection);
    }
    this.sendIce(connection);
    for (const member of group?.members.values() ?? []) {
      if (member !== connection && !member.detached) {
        this.send(member, { type: 'group-back', memberId: connection.id });
      }
    }
  }

  /**
   * After the API restarted nothing is in memory: the first of the two people of a call that
   * returns waits for the other, and both are paired when each has shown its own token. Only in
   * the first `DETACH_MS` after boot; later the call is gone.
   */
  private restore(connection: Connection, claim: ResumeClaim): void {
    const gone = () => this.send(connection, { type: 'resume-gone' });
    const now = Date.now();
    if (now - this.bootedAt >= DETACH_MS || claim.p === '') return gone();
    // A call on the SFU is restored only when the SFU is there to recompute its identities.
    if (claim.s === true && !this.media?.available) return gone();
    // Only a call that was alive at the restart: the token was issued before this process booted.
    if (claim.e - RESUME_TOKEN_TTL_MS >= this.bootedAt) return gone();
    const me = connection.participant as Participant;
    const slot = this.restoring.get(claim.c);
    if (!slot || slot.claim.m === claim.m) {
      // The first one back (or the same person back again: the newest socket counts).
      if (slot) clearTimeout(slot.timer);
      const timer = setTimeout(
        () => this.expireRestoring(claim.c),
        Math.max(1, this.bootedAt + DETACH_MS - now),
      );
      timer.unref();
      this.restoring.set(claim.c, { connection, claim, timer });
      this.send(connection, { type: 'partner-reconnecting' });
      return;
    }
    const first = slot.claim;
    const other = slot.connection;
    if (first.m !== claim.p || first.p !== claim.m || !this.connections.has(other.id)) {
      return gone();
    }
    clearTimeout(slot.timer);
    this.restoring.delete(claim.c);
    const otherMe = other.participant;
    if (
      !otherMe ||
      me.blocked.has(first.m) ||
      otherMe.blocked.has(me.userId) ||
      this.isBusy(other) ||
      this.matchmaker.isWaiting(other.id)
    ) {
      this.send(other, { type: 'partner-left' });
      return gone();
    }
    this.matchmaker.pair(otherMe, me);
    const call: CallLog = {
      id: claim.c,
      initiatorId: claim.i ? claim.m : claim.p,
      lines: [],
    };
    if (claim.s === true) {
      call.media = this.restoredPair(claim.c, other, connection);
      this.pairRooms.set(call.media.room, call);
    }
    for (const [side, partner] of [
      [other, connection],
      [connection, other],
    ] as const) {
      side.searchingSince = undefined;
      side.call = call;
      this.send(side, {
        type: 'resumed',
        ref: this.openRef(side, partner, call),
        resume: this.issueToken(side),
      });
      this.startReissue(side);
      this.sendIce(side);
    }
    // The one who came back first was told `partner-reconnecting`: now the partner is back.
    this.send(other, { type: 'partner-back' });
  }

  /**
   * The memory of a call on the SFU that came back after a restart: the room is the call's, the
   * two identities are recomputed (the same HMAC), and both are taken as in the room (their media
   * never stopped). The seats are in the database and the next reconcile renews them.
   */
  private restoredPair(callId: string, first: Connection, second: Connection): PairMedia {
    const room = pairRoom(callId);
    const users: [string, string] = [
      (first.participant as Participant).userId,
      (second.participant as Participant).userId,
    ];
    const identities = new Map(
      users.map((userId) => [this.media.identityOf(room, userId), userId]),
    );
    const state: PairMedia = {
      room,
      kind: 'random',
      state: 'active',
      people: [first.id, second.id],
      users,
      activeAt: Date.now(),
      identities,
      joined: new Set(identities.keys()),
      lastEventAt: new Map(),
      drops: new Map(),
    };
    return state;
  }

  private expireRestoring(callId: string): void {
    const slot = this.restoring.get(callId);
    if (!slot) return;
    this.restoring.delete(callId);
    this.send(slot.connection, { type: 'partner-left' });
  }

  // --- Media on the SFU ----------------------------------------------------------------------
  //
  // A page on the SFU path (`media: 'sfu'`) gets a room per pairing and per group, made by the API
  // (`VideochatMedia`). The pairing is made in memory at once, as on the older path, but stays
  // `pending` (nothing is sent, nothing is logged as a call) while the API makes the room, takes the
  // two seats and mints the two tokens; after each `await` it looks again at whether the pairing is
  // still `pending`, and whatever ended it meanwhile (`next`, `leave`, a lost socket, a block, a
  // suspension, a report) has already undone it (`cancelPending`).

  /** Starts a call on the SFU between two connections the matchmaker has just paired. */
  private startSfuCall(
    initiator: Connection,
    other: Connection,
    contact?: { ringId: string; calleeWasWaiting: boolean },
  ): void {
    const a = initiator.participant as Participant;
    const b = other.participant as Participant;
    const id = randomUUID();
    const state: PairMedia = {
      room: pairRoom(id),
      kind: contact ? 'contact' : 'random',
      state: 'pending',
      people: [initiator.id, other.id],
      users: [a.userId, b.userId],
      activeAt: 0,
      identities: new Map(),
      joined: new Set(),
      lastEventAt: new Map(),
      drops: new Map(),
      ...(contact
        ? {
            ring: {
              id: contact.ringId,
              calleeId: b.userId,
              calleeWasWaiting: contact.calleeWasWaiting,
            },
          }
        : {}),
    };
    const call: CallLog = { id, initiatorId: a.userId, lines: [], media: state };
    initiator.call = call;
    other.call = call;
    this.pairRooms.set(state.room, call);
    void this.openPair(initiator, other, call).catch((error: unknown) => {
      this.logger.error(`Videochat room ${state.room} failed: ${String(error)}`);
      this.failPair(call, 'unavailable');
    });
  }

  /** The room, the two seats (one admission) and the two tokens; `matched` only if all three hold. */
  private async openPair(initiator: Connection, other: Connection, call: CallLog): Promise<void> {
    const state = call.media as PairMedia;
    const { room, users } = state;
    const pending = () => state.state === 'pending';
    // What was made after the pairing ended is undone again.
    const undo = () => {
      if (!this.shuttingDown) this.later(this.media.close(room));
    };
    if (!this.media?.available) return this.failPair(call, 'unavailable');
    for (const userId of users) state.identities.set(this.media.identityOf(room, userId), userId);
    if (!(await this.media.prepare(room, PAIR_MAX_PEOPLE))) {
      return pending() ? this.failPair(call, 'unavailable') : undo();
    }
    if (!pending()) return undo();
    let seated: boolean;
    try {
      seated = await this.media.reserve(room, users);
    } catch (error) {
      this.logger.error(`Seats of ${room} not taken: ${String(error)}`);
      return pending() ? this.failPair(call, 'unavailable') : undo();
    }
    if (!pending()) return undo();
    if (!seated) return this.failPair(call, 'full');
    let tokens: MediaAccess[];
    try {
      tokens = await Promise.all(users.map((userId) => this.media.mint(room, userId)));
    } catch (error) {
      this.logger.error(`Tokens of ${room} not made: ${String(error)}`);
      return pending() ? this.failPair(call, 'unavailable') : undo();
    }
    if (!pending()) return undo();
    this.settlePair(initiator, other, call, tokens as [MediaAccess, MediaAccess]);
  }

  /** The room is ready: `matched` goes to both, with their tokens. */
  private settlePair(
    initiator: Connection,
    other: Connection,
    call: CallLog,
    tokens: [MediaAccess, MediaAccess],
  ): void {
    const state = call.media as PairMedia;
    state.state = 'active';
    const now = Date.now();
    state.activeAt = now;
    const waits = [initiator, other].flatMap((c) =>
      c.searchingSince === undefined ? [] : [now - c.searchingSince],
    );
    call.startedAt = now;
    call.waitedMs = waits.length ? waits.reduce((x, y) => x + y, 0) / waits.length : null;
    for (const connection of [initiator, other]) {
      connection.searchingSince = undefined;
      connection.waitingSent = undefined;
      connection.mediaErrorSent = false;
      if (connection.participant) connection.participant.widened = false;
      if (connection.waitTimer) clearTimeout(connection.waitTimer);
    }
    if (initiator.participant && other.participant) {
      this.remember(initiator.participant.userId, other.participant.userId);
      this.remember(other.participant.userId, initiator.participant.userId);
    }
    this.send(initiator, {
      type: 'matched',
      initiator: true,
      partner: this.partnerProfile(other),
      ref: this.openRef(initiator, other, call),
      resume: this.issueToken(initiator),
      media: tokens[0],
    });
    this.send(other, {
      type: 'matched',
      initiator: false,
      partner: this.partnerProfile(initiator),
      ref: this.openRef(other, initiator, call),
      resume: this.issueToken(other),
      media: tokens[1],
    });
    this.startReissue(initiator);
    this.startReissue(other);
    const timer = setTimeout(() => this.later(this.joinWindow(call)), PAIR_JOIN_MS);
    timer.unref();
    state.joinTimer = timer;
  }

  /**
   * The pairing could not get its room or its seats, and nobody was told of it. A random pairing
   * goes back to the front of the queue (the SFU pool waits 5 s); a contact call ends for both.
   */
  private failPair(call: CallLog, reason: 'unavailable' | 'full'): void {
    const state = call.media as PairMedia;
    if (state.state !== 'pending') return;
    state.state = 'ended';
    this.pairRooms.delete(state.room);
    if (!this.shuttingDown) this.later(this.media.close(state.room));
    const first = this.connections.get(state.people[0]);
    const second = this.connections.get(state.people[1]);
    for (const side of [first, second]) {
      if (side?.call === call) side.call = undefined;
    }
    if (state.kind === 'random') {
      if (first?.participant && second?.participant) {
        this.matchmaker.requeue(second.participant, first.participant);
      } else {
        this.matchmaker.remove(state.people[0]);
      }
      this.matchmaker.holdSfu(Date.now() + SFU_HOLD_MS);
      for (const side of [first, second]) {
        if (!side) continue;
        // One error per search: the waiting goes on meanwhile.
        if (reason === 'unavailable' && !side.mediaErrorSent) {
          side.mediaErrorSent = true;
          this.error(side, 'media-unavailable');
        }
        this.sendWaiting(side, this.matchmaker.waitingIn('sfu') - 1);
      }
      return;
    }
    this.matchmaker.remove(state.people[0]);
    for (const side of [first, second]) {
      if (!side) continue;
      if (reason === 'unavailable') this.error(side, 'media-unavailable');
      this.send(side, {
        type: 'call-ended',
        callId: state.ring?.id ?? '',
        reason: reason === 'full' ? 'busy' : 'offline',
      });
    }
    if (state.ring?.calleeWasWaiting && second && this.connections.has(second.id)) {
      this.join(second);
    }
  }

  /**
   * Somebody ended a pairing whose `matched` was never sent. The room is undone; the one who
   * stays is put back to searching (a contact call: told `offline`), and both wait out the
   * cooldown before being paired again.
   */
  private cancelPending(leaver: Connection, survivor: Connection | undefined, call: CallLog): void {
    const state = call.media as PairMedia;
    state.state = 'ended';
    this.pairRooms.delete(state.room);
    this.clearPairTimers(state);
    leaver.call = undefined;
    if (survivor?.call === call) survivor.call = undefined;
    if (!this.shuttingDown) this.later(this.media.close(state.room));
    const until = Date.now() + REMATCH_COOLDOWN_MS;
    if (leaver.participant && survivor?.participant) {
      leaver.participant.lastPartner = { userId: survivor.participant.userId, until };
      survivor.participant.lastPartner = { userId: leaver.participant.userId, until };
    }
    if (!survivor || !this.connections.has(survivor.id) || survivor.detached) return;
    if (state.kind === 'contact') {
      this.send(survivor, { type: 'call-ended', callId: state.ring?.id ?? '', reason: 'offline' });
      if (state.ring?.calleeWasWaiting && survivor.participant?.userId === state.ring.calleeId) {
        this.join(survivor);
      }
      return;
    }
    this.join(survivor);
  }

  /** The call on the SFU is over: its room is deleted, its seats released, its timers stopped. */
  private closePair(call: CallLog): void {
    const state = call.media;
    if (!state || state.state === 'ended') return;
    state.state = 'ended';
    this.pairRooms.delete(state.room);
    this.clearPairTimers(state);
    // A deploy never ends a call: nothing is deleted or released while the process shuts down.
    if (!this.shuttingDown) this.later(this.media.close(state.room));
  }

  private clearPairTimers(state: PairMedia): void {
    if (state.joinTimer) clearTimeout(state.joinTimer);
    state.joinTimer = undefined;
    for (const drop of state.drops.values()) clearTimeout(drop.timer);
    state.drops.clear();
    if (state.restoring) clearTimeout(state.restoring.timer);
    state.restoring = undefined;
  }

  /** The media ended the pairing (a member did not come back, the room is lost): both are told. */
  private endPairBoth(call: CallLog): void {
    const state = call.media;
    if (!state || state.state !== 'active') return;
    const first = this.connections.get(state.people[0]) ?? this.connections.get(state.people[1]);
    if (!first) return this.closePair(call);
    this.endCall(first);
    // `endCall` told the other one; this one is told too (their socket is there, their media is not).
    if (first.detached) this.disconnected(first);
    else this.send(first, { type: 'partner-left' });
  }

  /**
   * 30 s after `matched`: fewer than two people joined the room, so the pairing ends, after the SFU
   * was asked (a webhook that never came must not end a call that is there), as the drop timer does.
   */
  private async joinWindow(call: CallLog, checks = 1): Promise<void> {
    const state = call.media;
    if (!state || state.state !== 'active') return;
    const joined = () => state.joined.size;
    if (
      decideJoinWindow({ state: state.state, joined: joined(), people: PAIR_MAX_PEOPLE }) === 'stop'
    ) {
      return;
    }
    let present: number | 'unknown' = 'unknown';
    try {
      const listed = await this.media.participants(state.room);
      present = [...state.identities.keys()].filter((identity) => listed.includes(identity)).length;
    } catch (error) {
      this.logger.warn(`Participants of ${state.room} not listed: ${String(error)}`);
    }
    if (this.shuttingDown) return;
    const decision = decideJoinCheck({
      state: state.state,
      joined: joined(),
      present,
      people: PAIR_MAX_PEOPLE,
      checks,
    });
    if (decision === 'end') this.endPairBoth(call);
    else if (decision === 'ask-again') {
      const timer = setTimeout(() => this.later(this.joinWindow(call, checks + 1)), DROP_MS);
      timer.unref();
      state.joinTimer = timer;
    } else if (typeof present === 'number' && present >= PAIR_MAX_PEOPLE) {
      for (const identity of state.identities.keys()) state.joined.add(identity);
      state.joinTimer = undefined;
    }
  }

  /** A member's media left: the pairing waits 20 s for them, then asks the SFU and ends. */
  private armDrop(call: CallLog, identity: string, checks = 1): void {
    const state = call.media as PairMedia;
    if (state.drops.has(identity)) return;
    const timer = setTimeout(() => this.later(this.checkDrop(call, identity)), DROP_MS);
    timer.unref();
    state.drops.set(identity, { timer, checks });
  }

  private async checkDrop(call: CallLog, identity: string): Promise<void> {
    const state = call.media as PairMedia;
    const checks = state.drops.get(identity)?.checks ?? 1;
    state.drops.delete(identity);
    let present: boolean | 'unknown' = 'unknown';
    try {
      present = (await this.media.participants(state.room)).includes(identity);
    } catch (error) {
      this.logger.warn(`Participants of ${state.room} not listed: ${String(error)}`);
    }
    const decision = decideDrop({
      state: state.state,
      restoring: state.restoring !== undefined,
      present,
      checks,
    });
    if (decision === 'ask-again') this.armDrop(call, identity, checks + 1);
    else if (decision === 'end') this.endPairBoth(call);
  }

  /** A `room_finished` that was not ours: the room is made again when somebody asks, for 60 s. */
  private enterRestoring(call: CallLog): void {
    const state = call.media as PairMedia;
    for (const drop of state.drops.values()) clearTimeout(drop.timer);
    state.drops.clear();
    if (state.restoring) clearTimeout(state.restoring.timer);
    const timer = setTimeout(() => {
      if (state.restoring) this.endPairBoth(call);
    }, RESTORING_MS);
    timer.unref();
    state.restoring = { timer };
  }

  // --- A new token (`media-token`) -------------------------------------------------------------

  /** Runs what follows a decision off the socket's path: a failure is logged, never thrown. */
  private later(work: Promise<unknown>): void {
    work.catch((error: unknown) => {
      this.logger.warn(`Media work failed: ${String(error)}`);
    });
  }

  /** A seat taken for somebody who is no longer a person of that pairing or group goes back. */
  private giveBackIfGone(room: string, userId: string): void {
    if (!this.shuttingDown && !this.isMemberOf(room, userId)) {
      this.later(this.media.giveBack(room, userId));
    }
  }

  /** Whether a room is owned, now, by a pairing or a group in memory. */
  private ownsRoom(room: string): boolean {
    if (this.pairRooms.has(room)) return true;
    const groupId = groupIdOfRoom(room);
    return groupId !== null && this.groups.get(groupId)?.media?.room === room;
  }

  /** Owned now, or the room of a call that is waiting for its second person after a restart. */
  private roomIsOwned(room: string): boolean {
    if (this.ownsRoom(room)) return true;
    const callId = callIdOfRoom(room);
    return callId !== null && this.restoring.has(callId);
  }

  /**
   * Whether the account is still a person of that pairing or group (a resumed socket included:
   * decided by the account, not by the room existing or by the socket).
   */
  private isMemberOf(room: string, userId: string): boolean {
    const call = this.pairRooms.get(room);
    if (call?.media) return call.media.state !== 'ended' && call.media.users.includes(userId);
    const groupId = groupIdOfRoom(room);
    const group = groupId ? this.groups.get(groupId) : undefined;
    if (!group?.media || group.media.room !== room) return false;
    return [...group.members.values()].some((member) => member.participant?.userId === userId);
  }

  private async mediaToken(connection: Connection): Promise<void> {
    const me = connection.participant as Participant;
    const call = connection.call?.media ? connection.call : undefined;
    const group = call ? undefined : connection.group?.media ? connection.group : undefined;
    const room = call?.media?.room ?? group?.media?.room;
    const denied = () => this.error(connection, 'media-denied');
    if (!room || !this.media?.available) return denied();
    const other = call?.media?.users.find((userId) => userId !== me.userId);
    // The same pairing or group, still running, and nothing between the people.
    const holds = () =>
      this.connections.has(connection.id) &&
      (call
        ? connection.call === call && call.media?.state === 'active'
        : connection.group === group && this.groups.get(group?.id ?? '') === group);
    const blocked = () =>
      call
        ? other !== undefined && this.blockedBetween(connection, other)
        : this.blockedGroup(connection);
    const check = (standingOk: boolean, revoked: boolean) =>
      checkMediaToken({
        inCall: holds(),
        ending: call ? call.media?.state !== 'active' : false,
        standingOk,
        blocked: blocked(),
        revoked,
      });
    if (check(true, false)) return denied();
    let standingOk = false;
    let revoked = true;
    try {
      standingOk = await this.videochat.canConnect(me.userId);
      revoked = await this.media.isRevoked(room, this.media.identityOf(room, me.userId));
    } catch (error) {
      this.logger.error(`Media token checks failed: ${String(error)}`);
      return this.error(connection, 'media-unavailable');
    }
    if (check(standingOk, revoked)) return denied();
    try {
      const access = await this.media.issue(
        room,
        me.userId,
        call ? PAIR_MAX_PEOPLE : GROUP_MAX_PEOPLE,
      );
      if (check(true, false)) {
        // Ended during the issue: the seat it took must not outlive the person's place.
        this.giveBackIfGone(room, me.userId);
        return denied();
      }
      this.send(connection, { type: 'media-token', media: access });
    } catch (error) {
      if (!(error instanceof VideochatMediaError)) {
        this.logger.error(`Media token failed: ${String(error)}`);
      }
      this.giveBackIfGone(room, me.userId);
      this.error(connection, 'media-unavailable');
    }
  }

  // --- Groups on the SFU ---------------------------------------------------------------------

  /** Whether the person and anyone in their group blocked each other. */
  private blockedGroup(connection: Connection): boolean {
    const group = connection.group;
    return !group || this.blockedWith(group, connection);
  }

  /** The creator's room, seat and token: a group that cannot have them is not made. */
  private async openGroupRoom(
    connection: Connection,
    groupId: string,
  ): Promise<{ room: string; access: MediaAccess } | 'full' | 'unavailable'> {
    const room = groupRoom(groupId);
    const userId = (connection.participant as Participant).userId;
    if (!this.media?.available || !(await this.media.prepare(room, GROUP_MAX_PEOPLE))) {
      return 'unavailable';
    }
    try {
      if (!(await this.media.reserve(room, [userId]))) {
        await this.media.close(room);
        return 'full';
      }
      return { room, access: await this.media.mint(room, userId) };
    } catch (error) {
      this.logger.error(`Group room ${room} not ready: ${String(error)}`);
      await this.media.close(room);
      return 'unavailable';
    }
  }

  /**
   * An accepted invitation: the seat and the token are made, then everything is looked at again
   * (the group, the invitation, the place, the blocks, the socket). If something changed, the seat
   * goes back and the person is told as for an invitation that ended.
   */
  private async joinGroupRoom(
    connection: Connection,
    group: Group,
    invite: GroupInvite,
  ): Promise<void> {
    const me = connection.participant as Participant;
    const room = (group.media as GroupMedia).room;
    const giveBack = () => this.giveBackIfGone(room, me.userId);
    let access: MediaAccess;
    try {
      if (!(await this.media.reserve(room, [me.userId]))) {
        return this.endInvite(group, me.userId, 'busy');
      }
      access = await this.media.mint(room, me.userId);
    } catch (error) {
      this.logger.error(`Seat in ${room} not made: ${String(error)}`);
      giveBack();
      this.error(connection, 'media-unavailable');
      return this.endInvite(group, me.userId, 'gone');
    }
    const open = () =>
      this.connections.has(connection.id) &&
      this.groups.get(group.id) === group &&
      group.invites.get(me.userId) === invite &&
      invite.to === connection &&
      !invite.silent;
    const fits = () =>
      open() && !this.blockedWith(group, connection) && group.members.size < GROUP_MAX;
    if (fits()) {
      // Somebody who was removed by force (they blocked a member) and is invited again after that
      // member left is let in, as on the older path: the block check above is against the people
      // who are here now, and the old revocation goes before the token reaches them.
      try {
        await this.media.unrevoke(room, me.userId);
      } catch (error) {
        this.logger.error(`Revocation in ${room} not lifted: ${String(error)}`);
        giveBack();
        this.error(connection, 'media-unavailable');
        return open() ? this.endInvite(group, me.userId, 'gone') : undefined;
      }
      if (fits()) return this.commitGroupJoin(connection, group, invite, access);
    }
    giveBack();
    if (!open()) return;
    if (this.blockedWith(group, connection)) {
      this.endInvite(group, me.userId, 'declined', undefined, '');
    } else {
      this.endInvite(group, me.userId, 'full');
    }
  }

  /**
   * A person leaves a group's room: removed and their seat released; forced ones are revoked first.
   * A deploy starting does not stop a forced removal (a block, a suspension): the person must not stay
   * in the room because the revocation was being written. Only their having come back stops it.
   */
  private removeFromGroupRoom(room: string, userId: string, forced: boolean): void {
    if (this.shuttingDown && !forced) return;
    void (async () => {
      if (forced) {
        try {
          await this.media.revoke(room, userId);
        } catch (error) {
          this.logger.warn(`Revocation in ${room} not written: ${String(error)}`);
        }
      }
      if (this.shuttingDown && !forced) return;
      await this.media.leave(
        room,
        userId,
        new Date(),
        () => (this.shuttingDown && !forced) || this.isMemberOf(room, userId),
      );
    })().catch((error: unknown) => {
      this.logger.warn(`Member not removed from ${room}: ${String(error)}`);
    });
  }

  /** Who is in the group, by SFU identity, so that tiles are mapped to members. */
  private sendGroupState(group: Group, only?: Connection): void {
    if (!group.media) return;
    const room = group.media.room;
    const members = [...group.members.values()].flatMap((member) =>
      member.participant
        ? [{ member: member.id, identity: this.media.identityOf(room, member.participant.userId) }]
        : [],
    );
    for (const member of only ? [only] : group.members.values()) {
      this.send(member, { type: 'group-state', members });
    }
  }

  /** The group's room is lost: every member is told and the group is over. */
  private dissolveGroup(group: Group): void {
    for (const member of group.members.values()) {
      member.group = undefined;
      this.stopReissue(member);
      this.send(member, { type: 'group-ended' });
    }
    group.members.clear();
    for (const userId of group.invites.keys()) this.endInvite(group, userId, 'gone');
    this.groups.delete(group.id);
    if (group.media && !this.shuttingDown) this.later(this.media.close(group.media.room));
  }

  /** After a restart: each connected person the SFU lists in a room nobody owns is told it ended. */
  private async announceGroupEnded(room: string): Promise<void> {
    let present: Set<string>;
    try {
      present = new Set(await this.media.participants(room));
    } catch {
      return;
    }
    if (this.shuttingDown) return;
    for (const connection of this.byUser.values()) {
      const userId = connection.participant?.userId;
      if (userId && present.has(this.media.identityOf(room, userId))) {
        this.send(connection, { type: 'group-ended' });
      }
    }
  }

  // --- The SFU's webhook --------------------------------------------------------------------

  /** Who the API issued tokens for in a room it owns: identity to account. */
  private identitiesOfRoom(room: string): Map<string, string> | undefined {
    const call = this.pairRooms.get(room);
    if (call?.media) return call.media.identities;
    const groupId = groupIdOfRoom(room);
    const group = groupId ? this.groups.get(groupId) : undefined;
    if (!group?.media || group.media.room !== room) return undefined;
    return new Map(
      [...group.members.values()].flatMap((member) =>
        member.participant
          ? [[this.media.identityOf(room, member.participant.userId), member.participant.userId]]
          : [],
      ) as Array<[string, string]>,
    );
  }

  private eventTimes(room: string): Map<string, number> | undefined {
    const call = this.pairRooms.get(room);
    if (call?.media) return call.media.lastEventAt;
    const groupId = groupIdOfRoom(room);
    return groupId ? this.groups.get(groupId)?.media?.lastEventAt : undefined;
  }

  /** Joins, leaves and `room_finished` of our rooms. Nothing here ends a call while shutting down. */
  private async onMediaEvent(event: SfuEvent, now: Date): Promise<void> {
    if (this.shuttingDown) return;
    if (event.kind === 'participant_joined') return this.onMediaJoined(event, now);
    if (event.kind === 'participant_left') return this.onMediaLeft(event);
    if (event.kind === 'room_finished') return this.onMediaFinished(event, now);
  }

  private async onMediaJoined(event: SfuEvent, now: Date): Promise<void> {
    const { room, identity } = event;
    if (!identity) return;
    const revoked = await this.media.isRevoked(room, identity, now);
    // A deploy began during the await: the memory is being emptied, so nothing is decided from it.
    if (this.shuttingDown) return;
    // Read after the await: the pairing or the group may have ended meanwhile.
    const members = this.identitiesOfRoom(room);
    const decision = decideJoin({
      membership: members ? (members.has(identity) ? 'member' : 'not-member') : 'no-memory',
      revoked,
      msSinceBoot: now.getTime() - this.bootedAt,
    });
    if (decision === 'remove') return this.media.removeParticipant(room, identity, now);
    if (decision === 'ignore') return;
    const times = this.eventTimes(room);
    if (isStaleEvent(times?.get(identity), event.at.getTime())) return;
    times?.set(identity, event.at.getTime());
    const state = this.pairRooms.get(room)?.media;
    if (state) {
      state.joined.add(identity);
      const drop = state.drops.get(identity);
      if (drop) clearTimeout(drop.timer);
      state.drops.delete(identity);
      if (state.restoring) {
        clearTimeout(state.restoring.timer);
        state.restoring = undefined;
      }
      if (state.joined.size >= PAIR_MAX_PEOPLE && state.joinTimer) {
        clearTimeout(state.joinTimer);
        state.joinTimer = undefined;
      }
    }
    await this.media.confirmJoined(room, identity, now);
  }

  private onMediaLeft(event: SfuEvent): void {
    const { room, identity } = event;
    if (!identity) return;
    const call = this.pairRooms.get(room);
    const times = this.eventTimes(room);
    const stale = isStaleEvent(times?.get(identity), event.at.getTime());
    if (!stale && !event.replaced) times?.set(identity, event.at.getTime());
    const state = call?.media;
    const action = decideLeft({
      replaced: event.replaced,
      stale,
      known: state?.identities.has(identity) ?? false,
      state: state?.state ?? 'ended',
      restoring: state?.restoring !== undefined,
    });
    if (action === 'arm' && call) this.armDrop(call, identity);
  }

  private onMediaFinished(event: SfuEvent, now: Date): void {
    const call = this.pairRooms.get(event.room);
    if (!call?.media) return;
    const action = decideFinished({
      ownDelete: this.media.wasOwnDelete(event.room, now),
      state: call.media.state,
    });
    if (action === 'restore') this.enterRestoring(call);
  }

  // --- The minute reconcile ------------------------------------------------------------------

  /**
   * Once a minute: the seats of every running pairing and group are renewed from memory (the
   * database only, so it holds while the SFU does not answer); then the API's rooms are compared
   * with the SFU's list. A room gone for more than 60 s ends its pairing (a group: `group-ended`),
   * a member found missing starts the 20 s timer, and a room no pairing or group owns is deleted,
   * never in the 45 s after a boot (the calls that were running come back then).
   */
  async reconcileMedia(now = new Date()): Promise<void> {
    if (!this.media?.available || this.shuttingDown) return;
    const running = [...this.pairRooms.values()].filter((call) => call.media?.state === 'active');
    const groups = [...this.groups.values()].filter((group) => group.media);
    const warn = (what: string, error: unknown) =>
      this.logger.warn(`${what} failed: ${String(error)}`);
    // A deploy may start at any `await` below: from then on nothing is decided from what this round
    // read, because the memory it read is being emptied and every live room would look like an orphan.
    const stopped = () => this.shuttingDown;
    /** Seats a renewal took again for people who left meanwhile go back. */
    const renew = async (room: string, users: string[]) => {
      try {
        for (const userId of await this.media.renewSeats(room, users, now)) {
          if (!this.isMemberOf(room, userId) && !stopped()) {
            this.later(this.media.giveBack(room, userId, now));
          }
        }
      } catch (error) {
        warn('Seats', error);
      }
    };
    for (const call of running) {
      if (stopped()) return;
      const state = call.media as PairMedia;
      if (state.state !== 'active') continue;
      await renew(state.room, state.users);
    }
    for (const group of groups) {
      if (stopped()) return;
      if (this.groups.get(group.id) !== group) continue;
      const users = [...group.members.values()].flatMap((m) =>
        m.participant ? [m.participant.userId] : [],
      );
      await renew((group.media as GroupMedia).room, users);
    }
    let listed: Awaited<ReturnType<VideochatMedia['listRooms']>>;
    try {
      listed = await this.media.listRooms();
    } catch (error) {
      warn('Rooms not listed:', error);
      return;
    }
    if (stopped()) return;
    const names = new Set(listed.map((room) => room.name));
    this.gone.observe(
      [
        ...running.map((call) => (call.media as PairMedia).room),
        ...groups.map((group) => (group.media as GroupMedia).room),
      ],
      names,
      now,
    );
    for (const call of running) {
      if (stopped()) return;
      const state = call.media as PairMedia;
      if (state.state !== 'active' || state.restoring) continue;
      if (this.gone.goneFor(state.room, ROOM_GONE_MS, now)) {
        this.endPairBoth(call);
        continue;
      }
      // Somebody missing from a room that is there: the 20 s timer (a webhook may have been lost).
      if (!names.has(state.room) || now.getTime() - state.activeAt < PAIR_JOIN_MS) continue;
      try {
        const present = await this.media.participants(state.room);
        if (stopped()) return;
        for (const identity of state.identities.keys()) {
          if (!present.includes(identity) && state.state === 'active') this.armDrop(call, identity);
        }
      } catch (error) {
        warn('Participants', error);
      }
    }
    for (const group of groups) {
      if (
        this.groups.get(group.id) === group &&
        this.gone.goneFor((group.media as GroupMedia).room, ROOM_GONE_MS, now)
      ) {
        this.dissolveGroup(group);
      }
    }
    const owned = new Set<string>([
      ...this.pairRooms.keys(),
      ...[...this.groups.values()].flatMap((group) => (group.media ? [group.media.room] : [])),
    ]);
    const restoring = new Set([...this.restoring.keys()].map((callId) => pairRoom(callId)));
    const orphans = decideOrphans({
      rooms: listed.map((room) => ({ name: room.name, createdAt: roomCreatedAt(room) })),
      owned,
      restoring,
      now,
      bootedAt: this.bootedAt,
    });
    for (const room of orphans) {
      // Looked at again at the moment of each delete: a pairing or group may have taken the room
      // since the list was made, and a deploy may have begun.
      if (stopped() || this.roomIsOwned(room)) continue;
      if (room.startsWith('vg_')) await this.announceGroupEnded(room);
      if (stopped() || this.roomIsOwned(room)) continue;
      await this.media.close(room, now);
    }
    // Seats of a room nobody owns and the SFU does not list (a crash between the seats and the room).
    if (stopped() || now.getTime() - this.bootedAt < BOOT_GRACE_MS) return;
    try {
      for (const room of await this.media.roomsHeld(now)) {
        if (stopped()) return;
        if (!this.roomIsOwned(room) && !names.has(room)) await this.media.releaseSeats(room, now);
      }
    } catch (error) {
      warn('Seats of lost rooms', error);
    }
  }

  // --- Helpers -------------------------------------------------------------------------------

  private partnerConnection(connection: Connection): Connection | undefined {
    // Nothing reaches the person of a pairing that was not shown yet.
    if (connection.call?.media?.state === 'pending') return undefined;
    const partner = this.matchmaker.partnerOf(connection.id);
    return partner ? this.connections.get(partner.id) : undefined;
  }

  private send(connection: Connection, message: ServerMessage): void {
    if (connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(JSON.stringify(message));
    }
  }

  /** `ref`: with the answer to a press by reference, which press it answers. */
  private error(connection: Connection, code: VideochatErrorCode, ref?: string): void {
    this.send(connection, ref ? { type: 'error', code, ref } : { type: 'error', code });
  }

  private close(connection: Connection, code: number, reason: string, detachable = false): void {
    connection.socket.close(code, reason);
    // The partner hears at once, not when the close handshake ends.
    this.disconnected(connection, detachable);
  }
}
