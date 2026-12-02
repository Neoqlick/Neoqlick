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
import { liveWsClientMessageSchema } from './swipe-live.schemas.js';
import type { LiveTranscriptLine } from './swipe-live.repository.js';
import { SwipeLiveService, type LiveTicketPayload } from './swipe-live.service.js';

export const SWIPE_WS_PATH = WS_PATHS.swipe;

const MAX_MESSAGE_BYTES = 64 * 1024;
const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const MAX_SOCKETS_PER_IP = 10;
const COMMENT_WINDOW_MS = 10_000;
const COMMENT_LIMIT = 5;
const REACT_WINDOW_MS = 5_000;
const REACT_LIMIT = 10;

interface LiveConnection {
  id: string;
  socket: WebSocket;
  ip: string;
  alive: boolean;
  authTimer?: NodeJS.Timeout;
  session?: LiveTicketPayload;
  commentTimes: number[];
  reactTimes: number[];
}

interface LiveRoom {
  streamId: string;
  hostUserId: string;
  host: LiveConnection | null;
  hostGraceTimer?: NodeJS.Timeout;
  viewers: Map<string, LiveConnection>;
  kickedUsers: Set<string>;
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
  private httpServer: Server | null = null;
  private readonly socketsPerIp = new Map<string, number>();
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
    }
    this.rooms.clear();
    if (this.wss) {
      for (const client of this.wss.clients) client.terminate();
      this.wss.close();
      this.wss = null;
    }
  }

  private readonly onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!ownUpgrade(request, socket, SWIPE_WS_PATH)) return;

    const origin = request.headers.origin;
    if (origin && !this.config.swipeOrigins.includes(origin.replace(/\/+$/, ''))) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const ip = clientIp(request);
    if ((this.socketsPerIp.get(ip) ?? 0) >= MAX_SOCKETS_PER_IP) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    this.wss?.handleUpgrade(request, socket, head, (ws) => {
      this.wss?.emit('connection', ws, request);
    });
  };

  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    const ip = clientIp(request);
    this.socketsPerIp.set(ip, (this.socketsPerIp.get(ip) ?? 0) + 1);

    const conn: LiveConnection = {
      id: randomUUID(),
      socket,
      ip,
      alive: true,
      commentTimes: [],
      reactTimes: [],
    };

    conn.authTimer = setTimeout(() => {
      if (!conn.session) {
        this.send(conn, { type: 'error', code: 'AUTH_TIMEOUT' });
        socket.close(4001, 'Auth timeout');
      }
    }, AUTH_TIMEOUT_MS);
    conn.authTimer.unref();

    socket.on('pong', () => {
      conn.alive = true;
    });
    socket.on('message', (raw) => this.onMessage(conn, raw));
    socket.on('close', () => this.onClose(conn));
    socket.on('error', (error) => this.logger.debug(`Swipe WS error: ${String(error)}`));
  }

  private onMessage(conn: LiveConnection, raw: RawData): void {
    let parsedJson: unknown;
    try {
      const text = typeof raw === 'string' ? raw : Buffer.from(raw as Buffer).toString('utf8');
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
      this.handleAuth(conn, msg.ticket);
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
        this.handleComment(room, conn, msg.text);
        break;
      case 'react':
        this.handleReact(room, conn, msg.kind);
        break;
      case 'kick':
        this.handleKick(room, conn, msg.viewerId, msg.block === true);
        break;
      case 'end':
        if (conn.session.role === 'host') {
          void this.live.endFromGateway(room.streamId, conn.session.userId);
        }
        break;
    }
  }

  private handleAuth(conn: LiveConnection, ticketToken: string): void {
    if (conn.session) return;
    const payload = this.live.redeemTicket(ticketToken);
    if (!payload) {
      this.send(conn, { type: 'error', code: 'INVALID_TICKET' });
      conn.socket.close(4003, 'Invalid ticket');
      return;
    }

    if (conn.authTimer) {
      clearTimeout(conn.authTimer);
      conn.authTimer = undefined;
    }

    let room = this.rooms.get(payload.streamId);
    if (!room) {
      room = {
        streamId: payload.streamId,
        hostUserId: payload.role === 'host' ? payload.userId : '',
        host: null,
        viewers: new Map(),
        kickedUsers: new Set(),
        transcript: [],
      };
      this.rooms.set(payload.streamId, room);
    }

    if (payload.role === 'host') {
      room.hostUserId = payload.userId;
      if (room.hostGraceTimer) {
        clearTimeout(room.hostGraceTimer);
        room.hostGraceTimer = undefined;
      }
      if (room.host && room.host.id !== conn.id) {
        room.host.socket.close(4009, 'Replaced by another tab');
      }
      room.host = conn;
      conn.session = payload;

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
    if (room.viewers.size >= LIVE_MAX_VIEWERS) {
      this.send(conn, { type: 'error', code: 'ROOM_FULL' });
      conn.socket.close(4008, 'Room full');
      return;
    }

    conn.session = payload;
    room.viewers.set(conn.id, conn);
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
  }

  private handleSignal(
    room: LiveRoom,
    conn: LiveConnection,
    to: string | undefined,
    data: unknown,
  ): void {
    if (!conn.session) return;
    if (conn.session.role === 'host') {
      if (!to) return;
      const target = room.viewers.get(to);
      if (target) this.send(target, { type: 'signal', from: conn.id, data });
      return;
    }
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

    this.broadcastRoom(room, {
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
    this.broadcastRoom(room, {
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
    room.viewers.delete(viewerId);
    this.send(target, { type: 'kicked' });
    target.socket.close(4003, 'Removed by host');
    this.broadcastViewerCount(room);

    if (block) {
      void this.live.blockViewerFromLive(conn.session.userId, targetUserId, targetNickname);
    }
  }

  private onClose(conn: LiveConnection): void {
    if (conn.authTimer) clearTimeout(conn.authTimer);
    const count = (this.socketsPerIp.get(conn.ip) ?? 1) - 1;
    if (count <= 0) this.socketsPerIp.delete(conn.ip);
    else this.socketsPerIp.set(conn.ip, count);

    if (!conn.session) return;
    const room = this.rooms.get(conn.session.streamId);
    if (!room) return;

    if (conn.session.role === 'host' && room.host?.id === conn.id) {
      room.host = null;
      const hostUserId = conn.session.userId;
      room.hostGraceTimer = setTimeout(() => {
        if (!room.host && this.rooms.has(room.streamId)) {
          void this.live.endFromGateway(room.streamId, hostUserId);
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

  private forceEndRoom(streamId: string, reason: string): void {
    const room = this.rooms.get(streamId);
    if (!room) return;
    if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
    this.rooms.delete(streamId);

    if (room.host) {
      this.send(room.host, { type: 'ended', reason });
      room.host.socket.close(1000, 'Ended');
    }
    for (const viewer of room.viewers.values()) {
      this.send(viewer, { type: 'ended', reason });
      viewer.socket.close(1000, 'Ended');
    }
  }

  private handleBlock(a: string, b: string): void {
    for (const room of this.rooms.values()) {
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

  private broadcastViewerCount(room: LiveRoom): void {
    const count = room.viewers.size;
    const viewers = [...room.viewers.values()].map((viewer) => ({
      viewerId: viewer.id,
      nickname: viewer.session?.nickname ?? '—',
      verified: viewer.session?.verified ?? false,
    }));
    if (room.host) {
      this.send(room.host, { type: 'viewers', count, list: viewers });
    }
    for (const viewer of room.viewers.values()) {
      this.send(viewer, { type: 'viewers', count });
    }
    void this.live.syncViewerCount(room.streamId, count);
  }

  private broadcastRoom(room: LiveRoom, message: Record<string, unknown>): void {
    if (room.host) this.send(room.host, message);
    for (const viewer of room.viewers.values()) this.send(viewer, message);
  }

  private send(conn: LiveConnection, payload: Record<string, unknown>): void {
    if (conn.socket.readyState === WebSocket.OPEN) {
      conn.socket.send(JSON.stringify(payload));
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
    if (!this.wss) return;
    for (const socket of this.wss.clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      socket.ping();
    }
  }
}
