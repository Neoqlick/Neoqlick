import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { clientIp, ownUpgrade, rejectUpgrade, WS_PATHS } from '../../common/websocket/websocket.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { sharesContact } from './swipe-chat-guard.js';
import {
  heartsShownTo,
  joinedLineFor,
  LIVE_HEART_WINDOW_MS,
  LIVE_HEARTS_MESSAGES_PER_SECOND,
  LIVE_HOST_GRACE_MS,
  LIVE_JOIN_WINDOW_MS,
  LIVE_MAX_VIEWERS,
  LIVE_OLD_HEARTS_PER_WINDOW_MAX,
  LIVE_PROTOCOL_VERSION,
  LIVE_TRANSCRIPT_MAX,
  type JoinedPerson,
} from './swipe-live.rules.js';
import { liveWsClientMessageSchema, type LiveWsClientMessage } from './swipe-live.schemas.js';
import { LIVE_STAGE_PROTOCOL_VERSION } from './swipe-live-guest.rules.js';
import { SwipeLiveHiddenWordsService } from './swipe-live-hidden-words.service.js';
import {
  isGuestMessage,
  StageError,
  SwipeLiveStageService,
  type StagePerson,
  type StageRoomView,
} from './swipe-live-stage.service.js';
import type { OpenGuest } from './swipe-live-guest.repository.js';
import type { LiveTranscriptLine } from './swipe-live.repository.js';
import {
  SwipeLiveService,
  type ClosedRoomInfo,
  type LiveTicketPayload,
  type RoomSummary,
} from './swipe-live.service.js';

export const SWIPE_WS_PATH = WS_PATHS.swipe;

const MAX_MESSAGE_BYTES = 64 * 1024;
const AUTH_TIMEOUT_MS = 5_000;
export const HEARTBEAT_MS = 5_000;
/**
 * A socket that answers nothing this long is gone (no network, a phone that went off): the viewer
 * stops counting 5 to 10 seconds after. A host has longer: their Live does not depend on it.
 */
const VIEWER_SILENCE_MS = 8_000;
const HOST_SILENCE_MS = 30_000;
/** A round of the heartbeat later than this found the process busy. */
const ROUND_LATE_MS = 1_000;
/**
 * Sockets of one address that have not shown a valid ticket yet. Not the ones that have: a mobile
 * network puts many people behind one address, and an account holds one viewer socket anyway.
 */
const MAX_PENDING_SOCKETS_PER_IP = 10;
/**
 * The viewer count goes out with every join and leave. Above this many viewers, those of the same
 * instant share one message: nobody sees the wait, and a crowd coming in is not a flood.
 */
const COUNT_AT_ONCE_UP_TO = 20;
const COUNT_EVERY_MS = 100;
/** The names, which only the host gets, are long in a big room: at most this often there. */
const LIST_EVERY_MS = 1_000;
const MSG_WINDOW_MS = 10_000;
const VIEWER_MSG_LIMIT = 150;
const HOST_MSG_LIMIT = 800;
const SIGNAL_WINDOW_MS = 10_000;
const VIEWER_SIGNAL_LIMIT = 80;
const HOST_SIGNAL_LIMIT = 600;
const COMMENT_WINDOW_MS = 10_000;
const COMMENT_LIMIT = 5;
const REACT_WINDOW_MS = 5_000;
const REACT_LIMIT = 10;
const HEARTS_WINDOW_MS = 1_000;

type SignalPayload = Extract<LiveWsClientMessage, { type: 'signal' }>['data'];

interface LiveConnection {
  id: string;
  socket: WebSocket;
  ip: string;
  /** When the socket last answered a ping or said something. */
  seenAt: number;
  authenticating: boolean;
  authTimer?: NodeJS.Timeout;
  /** Counted in `pendingPerIp`: no valid ticket yet. */
  pending: boolean;
  session?: LiveTicketPayload;
  msgTimes: number[];
  signalTimes: number[];
  commentTimes: number[];
  reactTimes: number[];
  heartTimes: number[];
  /** The page speaks protocol 2 (`auth.v`): it gets hearts, joins, the pin and the comments switch. */
  v2: boolean;
  /** The page speaks protocol 3: it gets the stage's messages (guests) and may be invited. */
  v3: boolean;
  /** Joined a room and (for a viewer) its block list is loaded: comments and reactions reach it. */
  admitted: boolean;
}

/** A comment as it arrived: its id, author and time are fixed then, whenever it is delivered. */
interface NewComment {
  id: string;
  from: CommentAuthor['from'];
  text: string;
  at: string;
}

/**
 * What kind of fault this was, never its message: a database error carries the query's values, and
 * here those are made of a comment's text.
 */
function errorKind(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${error.name} ${code}` : error.name;
  }
  return 'unknown';
}

/** A comment on one line of the room: who wrote it, kept to filter the pin by block. */
interface CommentAuthor {
  userId: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
}

/** The pinned comment: a copy, so it outlives its line among the last ones. */
interface PinnedComment extends CommentAuthor {
  id: string;
  text: string;
  at: string;
}

interface LiveRoom {
  streamId: string;
  hostUserId: string;
  /** The Live runs on the SFU: only those have a stage. */
  sfu: boolean;
  host: LiveConnection | null;
  hostGraceTimer?: NodeJS.Timeout;
  /** A viewer count of a big room waiting to go out. */
  countTimer?: NodeJS.Timeout;
  countSentAt: number;
  /** The names of who watches, waiting to go out to the host of a big room. */
  listTimer?: NodeJS.Timeout;
  listSentAt: number;
  /** The count is being written: the write under way ends with the last one. */
  countStoring: boolean;
  viewers: Map<string, LiveConnection>;
  kickedUsers: Set<string>;
  /** Every viewer account that joined, for the room's life (it survives a kick). */
  attendees: Set<string>;
  /** Accounts with a block between them, either way: userId -> the others. */
  blocks: Map<string, Set<string>>;
  /** When the host's socket last dropped (ms). */
  hostLastDisconnectAt: number | null;
  transcript: LiveTranscriptLine[];
  /** Who wrote each of the lines in `transcript`, by comment id. */
  authors: Map<string, CommentAuthor>;
  pinned: PinnedComment | null;
  /**
   * The host may have hidden words. True until it is read once the room exists, if that read fails,
   * and from any addition of the host's on; a removal never sets it to false. While false no comment
   * costs a query.
   */
  hostHasWords: boolean;
  /** Counts the additions of the host's: a read that began before one never lowers the flag. */
  wordsAdded: number;
  /** The comments of an author still being checked, by account: the last one's turn is the tail. */
  checking: Map<string, Promise<void>>;
  /** The host's switch, stored with the row. */
  commentsOn: boolean;
  /** The comments switch is being written: the write under way ends with the last value. */
  commentsStoring: boolean;
  /** Hearts of the open window by sender account; no timer while it is empty. */
  heartTimer?: NodeJS.Timeout;
  hearts: Map<string, number>;
  /** People who joined in the open window, waiting for its end; the window's timer is open while set. */
  joinTimer?: NodeJS.Timeout;
  joinsWaiting: JoinedPerson[];
}

/**
 * WebSocket gateway for Swipe Live (`/v1/swipe/ws`, proxied by Nginx from `wss://swipe.neoqlick.com/ws`).
 * Relays 1-to-many WebRTC signaling between host and viewers, live chat comments, reactions and host kicks.
 */
@Injectable()
export class SwipeLiveGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveGateway.name);
  private wss: WebSocketServer | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private roundAt = Date.now();
  private httpServer: Server | null = null;
  private readonly connections = new Set<LiveConnection>();
  private readonly pendingPerIp = new Map<string, number>();
  private readonly rooms = new Map<string, LiveRoom>();

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly config: AppConfigService,
    private readonly live: SwipeLiveService,
    private readonly stage: SwipeLiveStageService,
    private readonly hiddenWords: SwipeLiveHiddenWordsService,
  ) {}

  onApplicationBootstrap(): void {
    this.live.registerRoomHooks({
      forceEnd: (streamId, reason) => this.forceEndRoom(streamId, reason),
      handleBlock: (a, b) => this.handleBlock(a, b),
      transcriptOf: (streamId) => [...(this.rooms.get(streamId)?.transcript ?? [])],
      isKicked: (streamId, userId) => this.rooms.get(streamId)?.kickedUsers.has(userId) ?? false,
      attendedBy: (streamId, userId) => this.rooms.get(streamId)?.attendees.has(userId) ?? false,
      viewerCount: () => this.viewerTotal(),
      rooms: () => this.roomSummaries(),
      dropViewers: (userIds, reason) => this.dropViewers(userIds, reason),
    });
    this.hiddenWords.onAdded((userId) => this.hostAddedWords(userId));
    this.stage.attach({
      room: (streamId) => {
        const room = this.rooms.get(streamId);
        return room ? this.stageView(room) : null;
      },
      remove: (streamId, userId, reason) => this.removeFromRoom(streamId, userId, reason),
    });

    const server = this.httpAdapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server || typeof server.on !== 'function') return;
    this.httpServer = server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    server.on('upgrade', this.onUpgrade);
    this.wss.on('connection', (socket, request) => this.onConnection(socket, request));

    this.heartbeat = setInterval(() => this.pingAll(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.httpServer) this.httpServer.off('upgrade', this.onUpgrade);
    for (const room of this.rooms.values()) {
      if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
      if (room.countTimer) clearTimeout(room.countTimer);
      if (room.listTimer) clearTimeout(room.listTimer);
      this.clearRoomTimers(room);
    }
    this.rooms.clear();
    this.connections.clear();
    if (this.wss) {
      // A deploy: everyone hears 1012 and comes back after a few seconds (not an abnormal close).
      for (const client of this.wss.clients) client.close(1012, 'Service restart');
      this.wss.close();
      this.wss = null;
    }
  }

  private readonly onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!ownUpgrade(request, socket, SWIPE_WS_PATH)) return;

    const origin = request.headers.origin;
    const normalized = origin ? origin.replace(/\/+$/, '') : null;
    if (
      (normalized && !this.config.swipeOrigins.includes(normalized)) ||
      (!normalized && this.config.isProduction)
    ) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const ip = clientIp(request);
    if ((this.pendingPerIp.get(ip) ?? 0) >= MAX_PENDING_SOCKETS_PER_IP) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    this.wss?.handleUpgrade(request, socket, head, (ws) => {
      this.wss?.emit('connection', ws, request);
    });
  };

  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    const ip = clientIp(request);
    this.pendingPerIp.set(ip, (this.pendingPerIp.get(ip) ?? 0) + 1);

    const conn: LiveConnection = {
      id: randomUUID(),
      socket,
      ip,
      seenAt: Date.now(),
      authenticating: false,
      pending: true,
      msgTimes: [],
      signalTimes: [],
      commentTimes: [],
      reactTimes: [],
      heartTimes: [],
      v2: false,
      v3: false,
      admitted: false,
    };
    this.connections.add(conn);

    conn.authTimer = setTimeout(() => {
      if (!conn.session && !conn.authenticating) {
        this.send(conn, { type: 'error', code: 'AUTH_TIMEOUT' });
        socket.close(4001, 'Auth timeout');
      }
    }, AUTH_TIMEOUT_MS);
    conn.authTimer.unref();

    socket.on('pong', () => {
      conn.seenAt = Date.now();
    });
    socket.on('message', (raw) => this.onMessage(conn, raw));
    socket.on('close', () => this.onClose(conn));
    socket.on('error', (error) => this.logger.debug(`Swipe WS error: ${String(error)}`));
  }

  private onMessage(conn: LiveConnection, raw: RawData): void {
    conn.seenAt = Date.now();
    const msgLimit = conn.session?.role === 'host' ? HOST_MSG_LIMIT : VIEWER_MSG_LIMIT;
    if (!this.allowRate(conn.msgTimes, msgLimit, MSG_WINDOW_MS)) {
      this.send(conn, { type: 'error', code: 'RATE_LIMIT' });
      return;
    }

    let parsedJson: unknown;
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.isBuffer(raw)
              ? raw.toString('utf8')
              : Buffer.from(raw).toString('utf8');
      parsedJson = JSON.parse(text);
    } catch {
      this.send(conn, { type: 'error', code: 'BAD_JSON' });
      return;
    }

    const parsed = liveWsClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.send(conn, { type: 'error', code: 'BAD_MESSAGE' });
      return;
    }

    const msg = parsed.data;
    if (msg.type === 'auth') {
      this.handleAuth(conn, msg.ticket, msg.v ?? 1).catch((error: unknown) => {
        this.logger.error(`Swipe Live WS auth crashed: ${String(error)}`);
        conn.socket.close(1011, 'Auth error');
      });
      return;
    }
    if (!conn.session) {
      this.send(conn, { type: 'error', code: 'UNAUTHENTICATED' });
      return;
    }

    const room = this.rooms.get(conn.session.streamId);
    if (!room) {
      this.send(conn, { type: 'ended', reason: 'ended' });
      conn.socket.close(1000, 'Stream ended');
      return;
    }

    switch (msg.type) {
      case 'signal':
        this.handleSignal(room, conn, msg.to, msg.data);
        break;
      case 'comment':
        // Ignored until the person's blocks are loaded (`ready` sent), so nothing slips past one.
        if (!conn.admitted) break;
        this.handleComment(room, conn, msg.text);
        break;
      case 'react':
        if (!conn.admitted) break;
        this.handleReact(room, conn);
        break;
      case 'hearts':
        // Only a viewer of the new protocol sends hearts (the host sees them, sends none).
        if (!conn.admitted || !conn.v2 || conn.session.role !== 'viewer') break;
        this.handleHearts(room, conn, msg.n);
        break;
      case 'pin':
        if (conn.session.role === 'host' && conn.v2) this.handlePin(room, conn, msg.commentId);
        break;
      case 'unpin':
        if (conn.session.role === 'host' && conn.v2) this.setPinned(room, null);
        break;
      case 'comments':
        if (conn.session.role === 'host' && conn.v2) this.handleCommentsSwitch(room, conn, msg.on);
        break;
      case 'kick':
        this.handleKick(room, conn, msg.viewerId, msg.block === true);
        break;
      case 'end':
        if (conn.session.role === 'host') {
          this.background('end', () =>
            this.live.endFromGateway(room.streamId, conn.session!.userId),
          );
        }
        break;
      case 'guest-ask':
      case 'guest-unask':
      case 'guest-go':
      case 'guest-back':
      case 'guest-invite':
      case 'guest-accept':
      case 'guest-decline':
      case 'guest-off':
        // The stage (protocol 3): its own service decides; this only passes the message in.
        if (conn.admitted && isGuestMessage(msg)) this.handleStage(room, conn, msg);
        break;
    }
  }

  private async handleAuth(
    conn: LiveConnection,
    ticketToken: string,
    version: number,
  ): Promise<void> {
    if (conn.session || conn.authenticating) return;
    conn.authenticating = true;
    const v2 = version >= LIVE_PROTOCOL_VERSION;
    const v3 = version >= LIVE_STAGE_PROTOCOL_VERSION;

    try {
      const payload = this.live.redeemTicket(ticketToken);
      if (!payload) {
        this.send(conn, { type: 'error', code: 'INVALID_TICKET' });
        conn.socket.close(4003, 'Invalid ticket');
        return;
      }
      this.notPending(conn);

      if (conn.authTimer) {
        clearTimeout(conn.authTimer);
        conn.authTimer = undefined;
      }

      // Open, not closed meanwhile, and the person (and the host) still in good standing.
      const admission = await this.live.admit(payload);
      if (admission !== 'ok') {
        this.send(conn, { type: 'ended', reason: admission === 'standing' ? 'standing' : 'ended' });
        conn.socket.close(1000, 'Stream ended');
        return;
      }
      // The people on camera, read before the page is let in: nothing awaits from the checks below to
      // the room, and `ready` is built with this list.
      const onCamera: OpenGuest[] = payload.sfu ? await this.stage.preload(payload.streamId) : [];
      if (conn.socket.readyState !== WebSocket.OPEN) return;
      // Nothing awaits between this check and the room below: a Live closed a moment ago stays closed.
      if (this.live.wasClosed(payload.streamId)) {
        this.send(conn, { type: 'ended', reason: 'ended' });
        conn.socket.close(1000, 'Stream ended');
        return;
      }

      // Read before the room is made (nothing awaits from the check above to the room below, but
      // this read does): a room that exists by then keeps its own value.
      let commentsOn = true;
      if (!this.rooms.has(payload.streamId)) {
        const stored = await this.live.commentsOn(payload.streamId);
        if (stored === null) {
          this.send(conn, { type: 'ended', reason: 'ended' });
          conn.socket.close(1000, 'Stream ended');
          return;
        }
        commentsOn = stored;
        if (conn.socket.readyState !== WebSocket.OPEN) return;
        if (this.live.wasClosed(payload.streamId)) {
          this.send(conn, { type: 'ended', reason: 'ended' });
          conn.socket.close(1000, 'Stream ended');
          return;
        }
      }

      let room = this.rooms.get(payload.streamId);
      if (!room) {
        room = {
          streamId: payload.streamId,
          hostUserId: payload.hostId,
          sfu: payload.sfu === true,
          host: null,
          viewers: new Map(),
          countSentAt: 0,
          listSentAt: 0,
          countStoring: false,
          kickedUsers: new Set(),
          attendees: new Set(),
          blocks: new Map(),
          hostLastDisconnectAt: null,
          transcript: [],
          authors: new Map(),
          pinned: null,
          hostHasWords: true,
          wordsAdded: 0,
          checking: new Map(),
          commentsOn,
          commentsStoring: false,
          hearts: new Map(),
          joinsWaiting: [],
        };
        this.rooms.set(payload.streamId, room);
        this.readHostWords(room);
      }

      if (payload.role === 'host') {
        room.hostUserId = payload.hostId;
        if (room.hostGraceTimer) {
          clearTimeout(room.hostGraceTimer);
          room.hostGraceTimer = undefined;
        }
        if (room.host && room.host.id !== conn.id) {
          room.host.socket.close(4009, 'Replaced by another tab');
        }
        room.host = conn;
        conn.session = payload;
        conn.v2 = v2;
        conn.v3 = v3;
        conn.admitted = true;

        // Whether the host's page speaks protocol 3 decides if the stage is open (set before `ready`).
        const view = this.stageView(room);
        this.stage.hostJoined(view, v3);
        const viewersList = [...room.viewers.values()].map((viewer) => ({
          viewerId: viewer.id,
          nickname: viewer.session?.nickname ?? '—',
          verified: viewer.session?.verified ?? false,
          ...(v3 ? { canGuest: viewer.v3 } : {}),
        }));
        this.send(conn, {
          type: 'ready',
          role: 'host',
          selfId: conn.id,
          viewers: viewersList,
          ...(v2 ? this.roomState(room, conn) : {}),
          ...(v3 ? this.stage.readyFor(view, this.personOf(room, conn), onCamera) : {}),
        });
        if (v3) this.refreshStage(view, this.personOf(room, conn), onCamera);
        // After a restart of the API the stored count is the one from before.
        this.storeViewerCount(room);
        // Ask host to initiate peer connections to any viewers already waiting.
        for (const viewer of room.viewers.values()) {
          this.send(conn, {
            type: 'viewer-joined',
            viewerId: viewer.id,
            nickname: viewer.session?.nickname ?? '—',
            verified: viewer.session?.verified ?? false,
          });
        }
        return;
      }

      // Viewer joining
      if (room.kickedUsers.has(payload.userId)) {
        this.send(conn, { type: 'error', code: 'KICKED' });
        conn.socket.close(4003, 'Kicked');
        return;
      }

      // A person watches one Live at a time, in one tab: their other viewer sockets (this room or
      // another) are closed, so they cannot hold several relay slots or bypass a kick.
      for (const other of this.rooms.values()) {
        let left = false;
        for (const [existingId, existing] of other.viewers) {
          if (existing.session?.userId !== payload.userId) continue;
          other.viewers.delete(existingId);
          if (other.host) this.send(other.host, { type: 'viewer-left', viewerId: existingId });
          existing.socket.close(4009, 'Replaced by another tab');
          left = true;
        }
        if (left && other !== room) {
          this.stage.personLeft(this.stageView(other), payload.userId);
          // Watching another Live: a turn on camera in this one ends at once.
          this.stage.movedAway(other.streamId, payload.userId);
          this.broadcastViewerCount(other);
        }
      }

      // The mesh's room cap. An SFU Live has none: only the server's capacity, checked at the token.
      if (!payload.sfu && room.viewers.size >= LIVE_MAX_VIEWERS) {
        this.send(conn, { type: 'error', code: 'ROOM_FULL' });
        conn.socket.close(4008, 'Room full');
        return;
      }

      conn.session = payload;
      conn.v2 = v2;
      conn.v3 = v3;
      // The first admission of this person to this Live: for an SFU Live the attendance row was
      // created with the ticket, for a mesh Live they are not among the room's attendees yet.
      const firstJoin = payload.sfu
        ? payload.firstJoin === true
        : !room.attendees.has(payload.userId);
      room.viewers.set(conn.id, conn);
      room.attendees.add(payload.userId);
      await this.loadBlocks(room, payload.userId, onCamera);
      // The Live may have closed (or the socket gone) while the blocks were read.
      if (this.rooms.get(room.streamId) !== room || room.viewers.get(conn.id) !== conn) return;
      // A block with the host made between the ticket and here, with no room yet to hear of it.
      if (room.blocks.get(payload.userId)?.has(room.hostUserId)) {
        room.kickedUsers.add(payload.userId);
        room.viewers.delete(conn.id);
        this.send(conn, { type: 'ended', reason: 'blocked' });
        conn.socket.close(4003, 'Blocked');
        this.broadcastViewerCount(room);
        return;
      }
      // A block with somebody on camera (they went on after the ticket was made): not in this room.
      if (onCamera.some((guest) => room.blocks.get(payload.userId)?.has(guest.userId))) {
        room.viewers.delete(conn.id);
        this.send(conn, { type: 'ended', reason: 'blocked' });
        conn.socket.close(4003, 'Blocked');
        this.broadcastViewerCount(room);
        return;
      }
      conn.admitted = true;
      const view = this.stageView(room);
      this.stage.bind(view, payload.userId, conn.id);
      this.send(conn, {
        type: 'ready',
        role: 'viewer',
        selfId: conn.id,
        viewerCount: room.viewers.size,
        hostOnline: room.host !== null,
        ...(v2 ? this.roomState(room, conn) : {}),
        ...(v3 ? this.stage.readyFor(view, this.personOf(room, conn), onCamera) : {}),
      });
      if (v3) this.refreshStage(view, this.personOf(room, conn), onCamera);
      if (firstJoin)
        this.announceJoin(room, { userId: payload.userId, nickname: payload.nickname });

      if (room.host) {
        this.send(room.host, {
          type: 'viewer-joined',
          viewerId: conn.id,
          nickname: payload.nickname,
          verified: payload.verified,
        });
      }
      this.broadcastViewerCount(room);
    } catch (error) {
      this.logger.warn(`Swipe Live WS auth failed: ${String(error)}`);
      conn.socket.close(1011, 'Auth error');
    } finally {
      conn.authenticating = false;
    }
  }

  private handleSignal(
    room: LiveRoom,
    conn: LiveConnection,
    to: string | undefined,
    data: SignalPayload,
  ): void {
    if (!conn.session) return;
    const limit = conn.session.role === 'host' ? HOST_SIGNAL_LIMIT : VIEWER_SIGNAL_LIMIT;
    if (!this.allowRate(conn.signalTimes, limit, SIGNAL_WINDOW_MS)) {
      this.send(conn, { type: 'error', code: 'RATE_LIMIT' });
      return;
    }

    if (conn.session.role === 'host') {
      if ('sdp' in data && data.sdp.type !== 'offer') return;
      if (!to) return;
      const target = room.viewers.get(to);
      if (target) this.send(target, { type: 'signal', from: conn.id, data });
      return;
    }

    if ('sdp' in data && data.sdp.type !== 'answer') return;
    if (room.host) {
      this.send(room.host, { type: 'signal', from: conn.id, data });
    }
  }

  private handleComment(room: LiveRoom, conn: LiveConnection, text: string): void {
    if (!conn.session) return;
    if (!room.commentsOn) {
      this.send(conn, { type: 'error', code: 'COMMENTS_OFF' });
      return;
    }
    if (!this.allowRate(conn.commentTimes, COMMENT_LIMIT, COMMENT_WINDOW_MS)) {
      this.send(conn, { type: 'error', code: 'RATE_LIMIT' });
      return;
    }
    if (sharesContact(text)) {
      this.send(conn, { type: 'error', code: 'CONTACT_BLOCKED' });
      return;
    }
    const at = new Date().toISOString();
    const id = randomUUID();
    const from = {
      nickname: conn.session.nickname,
      verified: conn.session.verified,
      isHost: conn.session.role === 'host',
    };
    const userId = conn.session.userId;
    // The host's own comments are never filtered. For anybody else the comment waits for the check
    // only if the host may have words, or an earlier comment of the same author still waits: the
    // order of one author's comments never changes, and a host with no words costs no query.
    if (from.isHost || (!room.hostHasWords && !room.checking.has(userId))) {
      this.deliverComment(room, conn, { id, from, text, at }, false);
      return;
    }
    const previous = room.checking.get(userId) ?? Promise.resolve();
    const turn: Promise<void> = previous
      .then(() => this.checkComment(room, conn, { id, from, text, at }))
      .catch((error: unknown) => {
        this.logger.error(`Swipe Live comment check failed: ${errorKind(error)}`);
      })
      .finally(() => {
        if (room.checking.get(userId) === turn) room.checking.delete(userId);
      });
    room.checking.set(userId, turn);
  }

  /**
   * One comment after its turn: looks for the host's hidden words (if the host may have any), then
   * checks again what can have changed during the wait, and delivers it. If the words cannot be read
   * the comment reaches only its author. Nothing here ever logs the text.
   */
  private async checkComment(
    room: LiveRoom,
    conn: LiveConnection,
    comment: NewComment,
  ): Promise<void> {
    let hidden = false;
    if (room.hostHasWords) {
      try {
        hidden = await this.hiddenWords.matches(room.hostUserId, comment.text);
      } catch (error) {
        hidden = true;
        this.logger.warn(`Swipe Live hidden words could not be read: ${errorKind(error)}`);
      }
    }
    // After the wait: the room still exists, the author is still in it (not gone, kicked or blocked
    // by the host, whose block removes them) and the host's switch still allows comments. Blocks
    // between people are read now, by the delivery, not as they were when the comment arrived.
    if (this.rooms.get(room.streamId) !== room) return;
    if (room.viewers.get(conn.id) !== conn || !conn.admitted || !conn.session) return;
    if (room.kickedUsers.has(conn.session.userId)) return;
    if (!room.commentsOn) {
      this.send(conn, { type: 'error', code: 'COMMENTS_OFF' });
      return;
    }
    this.deliverComment(room, conn, comment, hidden);
  }

  /**
   * Keeps the comment among the last lines and tells the room, or, if it is hidden, tells only its
   * author, as sent: it is not kept, so it cannot be pinned, reported as a comment or read later.
   */
  private deliverComment(
    room: LiveRoom,
    conn: LiveConnection,
    comment: NewComment,
    hidden: boolean,
  ): void {
    const { id, from, text, at } = comment;
    const message = { type: 'comment', id, from, text, at };
    if (hidden) {
      this.send(conn, message);
      return;
    }
    if (!conn.session) return;
    const entry: LiveTranscriptLine = { id, from: from.nickname, text, at };
    room.transcript.push(entry);
    room.authors.set(id, { userId: conn.session.userId, from });
    if (room.transcript.length > LIVE_TRANSCRIPT_MAX) {
      const dropped = room.transcript.shift();
      if (dropped?.id) room.authors.delete(dropped.id);
    }
    this.broadcastRoom(room, conn, message);
  }

  /** Whether the host has words, read once the room exists; a failed read leaves it true. */
  private readHostWords(room: LiveRoom): void {
    const added = room.wordsAdded;
    this.background('hidden words read', async () => {
      try {
        const has = await this.hiddenWords.hasAny(room.hostUserId);
        if (room.wordsAdded === added) room.hostHasWords = has;
      } catch (error) {
        this.logger.warn(`Swipe Live hidden words could not be read: ${errorKind(error)}`);
      }
    });
  }

  /** A host added words: their rooms look from the next comment on. */
  private hostAddedWords(userId: string): void {
    for (const room of this.rooms.values()) {
      if (room.hostUserId !== userId) continue;
      room.wordsAdded += 1;
      room.hostHasWords = true;
    }
  }

  /** What `ready` adds for a page of protocol 2: the version, the pin (as this person may see it), the switch. */
  private roomState(room: LiveRoom, to: LiveConnection): Record<string, unknown> {
    return {
      v: to.v3 ? LIVE_STAGE_PROTOCOL_VERSION : LIVE_PROTOCOL_VERSION,
      pinned: this.pinnedFor(room, to),
      commentsOn: room.commentsOn,
    };
  }

  private pinnedFor(room: LiveRoom, to: LiveConnection): Record<string, unknown> | null {
    const pin = room.pinned;
    if (!pin) return null;
    if (room.blocks.get(to.session?.userId ?? '')?.has(pin.userId)) return null;
    return { id: pin.id, from: pin.from, text: pin.text, at: pin.at };
  }

  private handlePin(room: LiveRoom, conn: LiveConnection, commentId: string): void {
    const line = room.transcript.find((entry) => entry.id === commentId);
    const author = room.authors.get(commentId);
    // Nor the comment of a person who was removed from the room or has a block with the host.
    if (!line || !author || room.kickedUsers.has(author.userId)) {
      this.send(conn, { type: 'error', code: 'COMMENT_GONE' });
      return;
    }
    this.setPinned(room, {
      id: commentId,
      userId: author.userId,
      from: author.from,
      text: line.text,
      at: line.at,
    });
  }

  /** Replaces the pin (or clears it) and tells every page of protocol 2, each as it may see it. */
  private setPinned(room: LiveRoom, pin: PinnedComment | null): void {
    if (room.pinned === null && pin === null) return;
    room.pinned = pin;
    for (const to of this.recipients(room)) {
      if (to.v2) this.send(to, { type: 'pinned', comment: this.pinnedFor(room, to) });
    }
  }

  private handleCommentsSwitch(room: LiveRoom, conn: LiveConnection, on: boolean): void {
    if (room.commentsOn === on) return;
    room.commentsOn = on;
    for (const to of this.recipients(room)) {
      if (to.v2) this.send(to, { type: 'comments', on });
    }
    if (room.commentsStoring || !conn.session) return;
    room.commentsStoring = true;
    const hostId = conn.session.userId;
    this.background('comments switch', async () => {
      try {
        let stored: boolean | null = null;
        while (stored !== room.commentsOn) {
          stored = room.commentsOn;
          await this.live.storeCommentsOn(room.streamId, hostId, stored);
        }
      } finally {
        room.commentsStoring = false;
      }
    });
  }

  /** The host and the viewers who have joined (blocks are loaded): everyone a message may reach. */
  private recipients(room: LiveRoom): LiveConnection[] {
    const all: LiveConnection[] = [];
    if (room.host?.admitted) all.push(room.host);
    for (const viewer of room.viewers.values()) if (viewer.admitted) all.push(viewer);
    return all;
  }

  // ---- Hearts and joins --------------------------------------------------------------------------

  private handleHearts(room: LiveRoom, conn: LiveConnection, n: number): void {
    if (!conn.session) return;
    // Past this the surplus is dropped without an error: no hand taps so fast.
    if (!this.allowRate(conn.heartTimes, LIVE_HEARTS_MESSAGES_PER_SECOND, HEARTS_WINDOW_MS)) return;
    this.addHearts(room, conn.session.userId, n);
  }

  /** One heart or many from this account into the open window; the first one opens it. */
  private addHearts(room: LiveRoom, userId: string, n: number): void {
    room.hearts.set(userId, (room.hearts.get(userId) ?? 0) + n);
    if (room.heartTimer) return;
    room.heartTimer = setTimeout(() => {
      room.heartTimer = undefined;
      if (this.rooms.get(room.streamId) === room) this.flushHearts(room);
    }, LIVE_HEART_WINDOW_MS);
    room.heartTimer.unref();
  }

  /** One message per recipient: the window's total less their own and their blocks'; same count, same message. */
  private flushHearts(room: LiveRoom): void {
    const byUser = room.hearts;
    room.hearts = new Map();
    let total = 0;
    for (const hearts of byUser.values()) total += hearts;
    if (total === 0) return;
    const built = new Map<number, Record<string, unknown>>();
    for (const to of this.recipients(room)) {
      const shown = heartsShownTo(
        byUser,
        total,
        to.session?.userId ?? '',
        room.blocks.get(to.session?.userId ?? ''),
      );
      if (shown === 0) continue;
      if (to.v2) {
        let message = built.get(shown);
        if (!message) {
          message = { type: 'hearts', n: shown };
          built.set(shown, message);
        }
        this.send(to, message);
        continue;
      }
      // An old page has no `hearts`: a few `react` messages, with no name.
      for (let i = 0; i < Math.min(shown, LIVE_OLD_HEARTS_PER_WINDOW_MAX); i += 1) {
        this.send(to, { type: 'react', id: randomUUID(), from: '', kind: 'HEART' });
      }
    }
  }

  /**
   * "<names> joined": the first join of a quiet room goes out at once and opens a window; joins in
   * it go out together when it ends, which opens the next one. A room with no joins has no timer.
   */
  private announceJoin(room: LiveRoom, person: JoinedPerson): void {
    if (room.joinTimer) {
      room.joinsWaiting.push(person);
      return;
    }
    this.sendJoined(room, [person]);
    this.openJoinWindow(room);
  }

  private openJoinWindow(room: LiveRoom): void {
    room.joinTimer = setTimeout(() => {
      room.joinTimer = undefined;
      if (this.rooms.get(room.streamId) !== room) return;
      const waiting = room.joinsWaiting.filter((person) => !room.kickedUsers.has(person.userId));
      room.joinsWaiting = [];
      if (waiting.length === 0) return;
      this.sendJoined(room, waiting);
      this.openJoinWindow(room);
    }, LIVE_JOIN_WINDOW_MS);
    room.joinTimer.unref();
  }

  private sendJoined(room: LiveRoom, joined: JoinedPerson[]): void {
    for (const to of this.recipients(room)) {
      if (!to.v2) continue;
      const userId = to.session?.userId ?? '';
      const line = joinedLineFor(joined, userId, room.blocks.get(userId));
      if (line) this.send(to, { type: 'joined', ...line });
    }
  }

  private clearRoomTimers(room: LiveRoom): void {
    if (room.heartTimer) clearTimeout(room.heartTimer);
    if (room.joinTimer) clearTimeout(room.joinTimer);
    room.heartTimer = undefined;
    room.joinTimer = undefined;
  }

  private handleReact(room: LiveRoom, conn: LiveConnection): void {
    if (!conn.session) return;
    if (!this.allowRate(conn.reactTimes, REACT_LIMIT, REACT_WINDOW_MS)) return;
    // Every kind an old page sends is a heart now; the room tells no name.
    this.addHearts(room, conn.session.userId, 1);
  }

  private handleKick(room: LiveRoom, conn: LiveConnection, viewerId: string, block: boolean): void {
    if (conn.session?.role !== 'host') return;
    const target = room.viewers.get(viewerId);
    if (!target || !target.session) return;

    const targetUserId = target.session.userId;
    const targetNickname = target.session.nickname;
    room.kickedUsers.add(targetUserId);
    // An SFU Live: the kick is stored (new tickets answer 403) and the participant is removed.
    if (conn.session.sfu) {
      const streamId = room.streamId;
      this.background('sfu kick', () => this.live.kickFromSfu(streamId, targetUserId));
    }

    for (const [id, viewer] of room.viewers) {
      if (viewer.session?.userId === targetUserId) {
        room.viewers.delete(id);
        this.send(viewer, { type: 'kicked' });
        viewer.socket.close(4003, 'Removed by host');
      }
    }
    if (room.pinned?.userId === targetUserId) this.setPinned(room, null);
    this.stage.personLeft(this.stageView(room), targetUserId);
    this.broadcastViewerCount(room);

    if (block) {
      const hostUserId = conn.session.userId;
      this.background('block', () =>
        this.live.blockViewerFromLive(hostUserId, targetUserId, targetNickname),
      );
    }
  }

  /** The socket showed a ticket or closed: it stops counting for its address. */
  private notPending(conn: LiveConnection): void {
    if (!conn.pending) return;
    conn.pending = false;
    const count = (this.pendingPerIp.get(conn.ip) ?? 1) - 1;
    if (count <= 0) this.pendingPerIp.delete(conn.ip);
    else this.pendingPerIp.set(conn.ip, count);
  }

  private onClose(conn: LiveConnection): void {
    this.connections.delete(conn);
    if (conn.authTimer) clearTimeout(conn.authTimer);
    this.notPending(conn);

    if (!conn.session) return;
    const room = this.rooms.get(conn.session.streamId);
    if (!room) return;

    if (conn.session.role === 'host' && room.host?.id === conn.id) {
      room.host = null;
      room.hostLastDisconnectAt = Date.now();
      // An SFU Live follows the media: the host has 60 s from `participant_left`, not this socket's grace.
      if (conn.session.sfu) return;
      const hostUserId = conn.session.userId;
      room.hostGraceTimer = setTimeout(() => {
        if (!room.host && this.rooms.has(room.streamId)) {
          this.background('grace end', () => this.live.endFromGateway(room.streamId, hostUserId));
        }
      }, LIVE_HOST_GRACE_MS);
      room.hostGraceTimer.unref();
      return;
    }

    if (room.viewers.delete(conn.id)) {
      if (room.host) {
        this.send(room.host, { type: 'viewer-left', viewerId: conn.id });
      }
      this.stage.personLeft(this.stageView(room), conn.session.userId);
      this.broadcastViewerCount(room);
    }
  }

  private forceEndRoom(streamId: string, reason: string): ClosedRoomInfo | null {
    const room = this.rooms.get(streamId);
    if (!room) return null;
    if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
    if (room.countTimer) clearTimeout(room.countTimer);
    if (room.listTimer) clearTimeout(room.listTimer);
    this.clearRoomTimers(room);
    this.rooms.delete(streamId);
    this.stage.roomClosed(streamId);

    if (room.host) {
      this.send(room.host, { type: 'ended', reason });
      room.host.socket.close(1000, 'Ended');
    }
    for (const viewer of room.viewers.values()) {
      this.send(viewer, { type: 'ended', reason });
      viewer.socket.close(1000, 'Ended');
    }
    return {
      attendees: room.attendees,
      kicked: room.kickedUsers,
      transcript: [...room.transcript],
    };
  }

  private handleBlock(a: string, b: string): void {
    for (const room of this.rooms.values()) {
      const inRoom = (userId: string): boolean =>
        [...room.viewers.values()].some((viewer) => viewer.session?.userId === userId);
      // Two viewers: they stop seeing each other's comments and reactions. One of them may have
      // left already, with a comment that is pinned or can be.
      if (inRoom(a) || inRoom(b)) {
        this.addBlock(room, a, b);
        // Whoever now has a block with the pinned comment's author stops seeing the pin.
        const author = room.pinned?.userId;
        if (author === a || author === b) {
          const other = author === a ? b : a;
          for (const to of this.recipients(room)) {
            if (to.v2 && to.session?.userId === other) {
              this.send(to, { type: 'pinned', comment: null });
            }
          }
        }
      }
      const hostId = room.hostUserId;
      if (!hostId) continue;
      const blockedViewerUserId = hostId === a ? b : hostId === b ? a : null;
      if (!blockedViewerUserId) continue;
      room.kickedUsers.add(blockedViewerUserId);
      if (room.pinned?.userId === blockedViewerUserId) this.setPinned(room, null);
      let removed = false;
      for (const [viewerId, viewer] of room.viewers) {
        if (viewer.session?.userId === blockedViewerUserId) {
          room.viewers.delete(viewerId);
          this.send(viewer, { type: 'ended', reason: 'blocked' });
          viewer.socket.close(4003, 'Blocked');
          if (room.host) this.send(room.host, { type: 'viewer-left', viewerId });
          removed = true;
        }
      }
      if (removed) {
        this.stage.personLeft(this.stageView(room), blockedViewerUserId);
        this.broadcastViewerCount(room);
      }
    }
  }

  /**
   * A person leaves one room without being kicked: a block with somebody on camera, or a lost
   * standing (they may come back when the guest is gone). Their sockets close.
   */
  private removeFromRoom(streamId: string, userId: string, reason: 'blocked' | 'standing'): void {
    const room = this.rooms.get(streamId);
    if (!room) return;
    let removed = false;
    for (const [id, viewer] of room.viewers) {
      if (viewer.session?.userId !== userId) continue;
      room.viewers.delete(id);
      this.send(viewer, { type: 'ended', reason });
      viewer.socket.close(4003, 'Not allowed');
      if (room.host) this.send(room.host, { type: 'viewer-left', viewerId: id });
      removed = true;
    }
    if (removed) {
      this.stage.personLeft(this.stageView(room), userId);
      this.broadcastViewerCount(room);
    }
  }

  // ---- The stage (guests): sockets lent to its service -----------------------------------------------

  private personOf(room: LiveRoom, conn: LiveConnection): StagePerson {
    const userId = conn.session?.userId ?? '';
    return {
      userId,
      nickname: conn.session?.nickname ?? '—',
      verified: conn.session?.verified ?? false,
      isHost: conn.session?.role === 'host',
      v3: conn.v3,
      socketId: conn.id,
      blockedWith: room.blocks.get(userId),
    };
  }

  /** The room's sockets as the stage reads them; built when needed, never kept. */
  private stageView(room: LiveRoom): StageRoomView {
    return {
      streamId: room.streamId,
      hostUserId: room.hostUserId,
      onSfu: room.sfu,
      people: () => this.recipients(room).map((to) => this.personOf(room, to)),
      commentAuthor: (commentId) => {
        const author = room.authors.get(commentId);
        const there = room.transcript.some((line) => line.id === commentId);
        // As the pin reads it: not a comment that left the last 30, nor one of somebody removed.
        return there && author && !room.kickedUsers.has(author.userId) ? author.userId : null;
      },
      learn: (userIds) => this.learnBlocks(room, userIds),
      send: (userId, message) => {
        if (room.host?.session?.userId === userId) {
          this.send(room.host, message);
          return;
        }
        for (const viewer of room.viewers.values()) {
          if (viewer.session?.userId === userId) this.send(viewer, message);
        }
      },
    };
  }

  private handleStage(
    room: LiveRoom,
    conn: LiveConnection,
    message: Parameters<SwipeLiveStageService['handle']>[2],
  ): void {
    this.stage
      .handle(this.stageView(room), this.personOf(room, conn), message)
      .catch((error: unknown) => {
        if (error instanceof StageError) {
          this.send(conn, { type: 'error', code: error.code });
          return;
        }
        this.logger.error(`Swipe Live stage message failed: ${String(error)}`);
      });
  }

  /** The list of people on camera changed while a page was being let in: it gets the new one. */
  private refreshStage(view: StageRoomView, person: StagePerson, seen: OpenGuest[]): void {
    this.stage.refreshIfStale(view, person, seen).catch((error: unknown) => {
      this.logger.error(`Swipe Live stage refresh failed: ${String(error)}`);
    });
  }

  /**
   * Runs work nobody awaits (the host ending the Live, the grace timer, a block, the viewer count):
   * whatever it throws or rejects with is logged and goes no further, so no promise is left
   * rejected for the process to die on.
   */
  private background(what: string, work: () => Promise<unknown>): void {
    try {
      work().catch((error: unknown) => {
        this.logger.error(`Swipe Live ${what} failed: ${String(error)}`);
      });
    } catch (error) {
      this.logger.error(`Swipe Live ${what} failed: ${String(error)}`);
    }
  }

  /**
   * How many are watching, to everyone in the room (and who, to the host). Every join and leave is a
   * message for each viewer, so in a big room those of the same instant are gathered, the last word
   * always sent.
   */
  private broadcastViewerCount(room: LiveRoom): void {
    if (room.countTimer) return;
    const wait = room.countSentAt + COUNT_EVERY_MS - Date.now();
    if (room.viewers.size <= COUNT_AT_ONCE_UP_TO || wait <= 0) {
      this.sendViewerCount(room);
      return;
    }
    room.countTimer = setTimeout(() => {
      room.countTimer = undefined;
      if (this.rooms.get(room.streamId) === room) this.sendViewerCount(room);
    }, wait);
    room.countTimer.unref();
  }

  private sendViewerCount(room: LiveRoom): void {
    room.countSentAt = Date.now();
    const count = room.viewers.size;
    const wait = room.listSentAt + LIST_EVERY_MS - Date.now();
    if (count <= COUNT_AT_ONCE_UP_TO || wait <= 0) {
      this.sendViewerList(room);
    } else {
      if (room.host) this.send(room.host, { type: 'viewers', count });
      room.listTimer ??= setTimeout(() => {
        if (this.rooms.get(room.streamId) === room) this.sendViewerList(room);
      }, wait).unref();
    }
    for (const viewer of room.viewers.values()) {
      this.send(viewer, { type: 'viewers', count });
    }
    this.storeViewerCount(room);
  }

  /** The count and who they are, to the host. */
  private sendViewerList(room: LiveRoom): void {
    clearTimeout(room.listTimer);
    room.listTimer = undefined;
    room.listSentAt = Date.now();
    if (!room.host) return;
    const hostSpeaks3 = room.host.v3;
    const list = [...room.viewers.values()].map((viewer) => ({
      viewerId: viewer.id,
      nickname: viewer.session?.nickname ?? '—',
      verified: viewer.session?.verified ?? false,
      // Whether an invitation can be shown there: only a page of protocol 3 has the preview.
      ...(hostSpeaks3 ? { canGuest: viewer.v3 } : {}),
    }));
    this.send(room.host, { type: 'viewers', count: list.length, list });
  }

  /** The count that the list of Lives shows: one write at a time, so the last one written is the last. */
  private storeViewerCount(room: LiveRoom): void {
    if (room.countStoring) return;
    room.countStoring = true;
    this.background('viewer count', async () => {
      try {
        let stored: number | null = null;
        while (stored !== room.viewers.size) {
          stored = room.viewers.size;
          await this.live.syncViewerCount(room.streamId, stored);
        }
      } finally {
        room.countStoring = false;
      }
    });
  }

  /** Comments and reactions: not to someone with a block with the sender, either way. */
  private broadcastRoom(
    room: LiveRoom,
    from: LiveConnection,
    message: Record<string, unknown>,
  ): void {
    const blockedWith = room.blocks.get(from.session?.userId ?? '');
    const reaches = (to: LiveConnection): boolean =>
      to.admitted && !blockedWith?.has(to.session?.userId ?? '');
    if (room.host && reaches(room.host)) this.send(room.host, message);
    for (const viewer of room.viewers.values()) {
      if (reaches(viewer)) this.send(viewer, message);
    }
  }

  /**
   * One query for the blocks between a newcomer and the viewers already in the room. The newcomer
   * is in `room.viewers` before this runs, so of two people who join at the same time the later
   * one's query sees the earlier one.
   */
  private async loadBlocks(
    room: LiveRoom,
    userId: string,
    onCamera: readonly OpenGuest[] = [],
  ): Promise<void> {
    // The host, whoever watches, and whoever left something behind that can still reach the
    // newcomer: a comment (the host can pin it), a join or hearts waiting for their window's end.
    const known = new Set([...room.authors.values()].map((author) => author.userId));
    for (const person of room.joinsWaiting) known.add(person.userId);
    for (const sender of room.hearts.keys()) known.add(sender);
    known.add(room.hostUserId);
    // Whoever is on camera is seen by everyone, with or without a chat socket.
    for (const guest of onCamera) known.add(guest.userId);
    if (room.pinned) known.add(room.pinned.userId);
    for (const viewer of room.viewers.values())
      if (viewer.session) known.add(viewer.session.userId);
    known.delete(userId);
    const others = [...known];
    const blocked = await this.live.blockedAmong(userId, others);
    for (const other of blocked) this.addBlock(room, userId, other);
  }

  /**
   * The blocks between these people (who just went on camera) and everyone in the room, read now: one
   * query per guest against the room's people, not one per viewer.
   */
  private async learnBlocks(room: LiveRoom, userIds: readonly string[]): Promise<void> {
    if (userIds.length === 0) return;
    const viewers = new Set<string>();
    for (const viewer of room.viewers.values()) {
      if (viewer.session) viewers.add(viewer.session.userId);
    }
    if (viewers.size === 0) return;
    await Promise.all(
      userIds.map(async (guestId) => {
        const others = [...viewers].filter((viewerId) => viewerId !== guestId);
        if (others.length === 0) return;
        for (const other of await this.live.blockedAmong(guestId, others)) {
          this.addBlock(room, guestId, other);
        }
      }),
    );
  }

  private addBlock(room: LiveRoom, a: string, b: string): void {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const set = room.blocks.get(x) ?? new Set<string>();
      set.add(y);
      room.blocks.set(x, set);
    }
  }

  private viewerTotal(): number {
    let total = 0;
    for (const room of this.rooms.values()) total += room.viewers.size;
    return total;
  }

  private roomSummaries(): RoomSummary[] {
    return [...this.rooms.values()].map((room) => ({
      streamId: room.streamId,
      hostUserId: room.hostUserId,
      hostConnected: room.host !== null,
      hostLastDisconnectAt: room.hostLastDisconnectAt,
      viewerUserIds: [...room.viewers.values()]
        .map((viewer) => viewer.session?.userId)
        .filter((id): id is string => id !== undefined),
    }));
  }

  /** Closes every viewer socket of these accounts in every room. */
  private dropViewers(userIds: ReadonlySet<string>, reason: string): void {
    for (const room of this.rooms.values()) {
      // What they wrote is not pinned any more, nor can it be, also when they had left.
      if (room.pinned && userIds.has(room.pinned.userId)) this.setPinned(room, null);
      for (const [commentId, author] of room.authors) {
        if (userIds.has(author.userId)) room.authors.delete(commentId);
      }
      room.joinsWaiting = room.joinsWaiting.filter((person) => !userIds.has(person.userId));
      for (const userId of userIds) room.hearts.delete(userId);
      let removed = false;
      for (const [id, viewer] of room.viewers) {
        if (!viewer.session || !userIds.has(viewer.session.userId)) continue;
        room.viewers.delete(id);
        this.send(viewer, { type: 'ended', reason });
        viewer.socket.close(4003, 'Not allowed');
        if (room.host) this.send(room.host, { type: 'viewer-left', viewerId: id });
        removed = true;
      }
      if (removed) {
        for (const userId of userIds) this.stage.personLeft(this.stageView(room), userId);
        this.broadcastViewerCount(room);
      }
    }
  }

  private send(conn: LiveConnection, payload: Record<string, unknown>): void {
    if (conn.socket.readyState !== WebSocket.OPEN) return;
    try {
      conn.socket.send(JSON.stringify(payload));
    } catch (error) {
      this.logger.debug(`Swipe WS send failed: ${String(error)}`);
    }
  }

  private allowRate(bucket: number[], limit: number, windowMs: number): boolean {
    const now = Date.now();
    while (bucket.length > 0 && now - bucket[0]! > windowMs) bucket.shift();
    if (bucket.length >= limit) return false;
    bucket.push(now);
    return true;
  }

  private pingAll(): void {
    const now = Date.now();
    // This process stopped for a while: the answers that wait in line are not silence.
    const late = now - this.roundAt > HEARTBEAT_MS + ROUND_LATE_MS;
    this.roundAt = now;
    for (const conn of this.connections) {
      const silence = conn.session?.role === 'viewer' ? VIEWER_SILENCE_MS : HOST_SILENCE_MS;
      if (!late && now - conn.seenAt > silence) {
        conn.socket.terminate();
        continue;
      }
      if (conn.socket.readyState === WebSocket.OPEN) {
        conn.socket.ping();
        // The page cannot see a ping: this tells it that its own side of the socket works.
        if (conn.session) this.send(conn, { type: 'beat' });
      }
    }
  }
}
