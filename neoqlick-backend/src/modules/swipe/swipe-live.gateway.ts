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
import { LIVE_HOST_GRACE_MS, LIVE_MAX_VIEWERS, LIVE_TRANSCRIPT_MAX } from './swipe-live.rules.js';
import { liveWsClientMessageSchema, type LiveWsClientMessage } from './swipe-live.schemas.js';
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
  /** Joined a room and (for a viewer) its block list is loaded: comments and reactions reach it. */
  admitted: boolean;
}

interface LiveRoom {
  streamId: string;
  hostUserId: string;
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
      this.handleAuth(conn, msg.ticket).catch((error: unknown) => {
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
        this.handleReact(room, conn, msg.kind);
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
    }
  }

  private async handleAuth(conn: LiveConnection, ticketToken: string): Promise<void> {
    if (conn.session || conn.authenticating) return;
    conn.authenticating = true;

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
      if (conn.socket.readyState !== WebSocket.OPEN) return;
      // Nothing awaits between this check and the room below: a Live closed a moment ago stays closed.
      if (this.live.wasClosed(payload.streamId)) {
        this.send(conn, { type: 'ended', reason: 'ended' });
        conn.socket.close(1000, 'Stream ended');
        return;
      }

      let room = this.rooms.get(payload.streamId);
      if (!room) {
        room = {
          streamId: payload.streamId,
          hostUserId: payload.hostId,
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
        };
        this.rooms.set(payload.streamId, room);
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
        conn.admitted = true;

        const viewersList = [...room.viewers.values()].map((viewer) => ({
          viewerId: viewer.id,
          nickname: viewer.session?.nickname ?? '—',
          verified: viewer.session?.verified ?? false,
        }));
        this.send(conn, {
          type: 'ready',
          role: 'host',
          selfId: conn.id,
          viewers: viewersList,
        });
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
        if (left && other !== room) this.broadcastViewerCount(other);
      }

      // The mesh's room cap. An SFU Live has none: only the server's capacity, checked at the token.
      if (!payload.sfu && room.viewers.size >= LIVE_MAX_VIEWERS) {
        this.send(conn, { type: 'error', code: 'ROOM_FULL' });
        conn.socket.close(4008, 'Room full');
        return;
      }

      conn.session = payload;
      room.viewers.set(conn.id, conn);
      room.attendees.add(payload.userId);
      await this.loadBlocks(room, payload.userId);
      // The Live may have closed (or the socket gone) while the blocks were read.
      if (this.rooms.get(room.streamId) !== room || room.viewers.get(conn.id) !== conn) return;
      conn.admitted = true;
      this.send(conn, {
        type: 'ready',
        role: 'viewer',
        selfId: conn.id,
        viewerCount: room.viewers.size,
        hostOnline: room.host !== null,
      });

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
    if (!this.allowRate(conn.commentTimes, COMMENT_LIMIT, COMMENT_WINDOW_MS)) {
      this.send(conn, { type: 'error', code: 'RATE_LIMIT' });
      return;
    }
    if (sharesContact(text)) {
      this.send(conn, { type: 'error', code: 'CONTACT_BLOCKED' });
      return;
    }
    const at = new Date().toISOString();
    const entry: LiveTranscriptLine = { from: conn.session.nickname, text, at };
    room.transcript.push(entry);
    if (room.transcript.length > LIVE_TRANSCRIPT_MAX) room.transcript.shift();

    this.broadcastRoom(room, conn, {
      type: 'comment',
      id: randomUUID(),
      from: {
        nickname: conn.session.nickname,
        verified: conn.session.verified,
        isHost: conn.session.role === 'host',
      },
      text,
      at,
    });
  }

  private handleReact(room: LiveRoom, conn: LiveConnection, kind: string): void {
    if (!conn.session) return;
    if (!this.allowRate(conn.reactTimes, REACT_LIMIT, REACT_WINDOW_MS)) return;
    this.broadcastRoom(room, conn, {
      type: 'react',
      id: randomUUID(),
      from: conn.session.nickname,
      kind,
    });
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
      this.broadcastViewerCount(room);
    }
  }

  private forceEndRoom(streamId: string, reason: string): ClosedRoomInfo | null {
    const room = this.rooms.get(streamId);
    if (!room) return null;
    if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
    if (room.countTimer) clearTimeout(room.countTimer);
    if (room.listTimer) clearTimeout(room.listTimer);
    this.rooms.delete(streamId);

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
      // Two viewers: they stop seeing each other's comments and reactions.
      if (inRoom(a) && inRoom(b)) this.addBlock(room, a, b);
      const hostId = room.hostUserId;
      if (!hostId) continue;
      const blockedViewerUserId = hostId === a ? b : hostId === b ? a : null;
      if (!blockedViewerUserId) continue;
      room.kickedUsers.add(blockedViewerUserId);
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
      if (removed) this.broadcastViewerCount(room);
    }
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
    const list = [...room.viewers.values()].map((viewer) => ({
      viewerId: viewer.id,
      nickname: viewer.session?.nickname ?? '—',
      verified: viewer.session?.verified ?? false,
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
  private async loadBlocks(room: LiveRoom, userId: string): Promise<void> {
    const others = [...room.viewers.values()]
      .map((viewer) => viewer.session?.userId)
      .filter((id): id is string => id !== undefined && id !== userId);
    if (others.length === 0) return;
    const blocked = await this.live.blockedAmong(userId, others);
    for (const other of blocked) this.addBlock(room, userId, other);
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
      let removed = false;
      for (const [id, viewer] of room.viewers) {
        if (!viewer.session || !userIds.has(viewer.session.userId)) continue;
        room.viewers.delete(id);
        this.send(viewer, { type: 'ended', reason });
        viewer.socket.close(4003, 'Not allowed');
        if (room.host) this.send(room.host, { type: 'viewer-left', viewerId: id });
        removed = true;
      }
      if (removed) this.broadcastViewerCount(room);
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
