import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import type { AppConfigService } from '../../config/app-config.service.js';
import { LIVE_HOST_GRACE_MS } from './swipe-live.rules.js';
import { HEARTBEAT_MS, SwipeLiveGateway } from './swipe-live.gateway.js';
import type { LiveRoomHooks, LiveTicketPayload, SwipeLiveService } from './swipe-live.service.js';
import type { OpenGuest } from './swipe-live-guest.repository.js';
import type { GuestEvent, SwipeLiveGuestService } from './swipe-live-guest.service.js';
import type { SwipeLiveHiddenWordsService } from './swipe-live-hidden-words.service.js';
import { SwipeLiveStageService } from './swipe-live-stage.service.js';

const OPEN = 1;
const CLOSED = 3;
const STREAM = '11111111-1111-4111-8111-111111111111';
const HOST = 'host-user';

class FakeSocket extends EventEmitter {
  readyState = OPEN;
  sent: Record<string, unknown>[] = [];
  closedWith: number | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1000;
    this.readyState = CLOSED;
    this.emit('close');
  }
  terminate(): void {
    this.close(1006);
  }
  /** The phone behind it is there: it answers the pings. */
  answers = true;
  ping(): void {
    if (this.answers) this.emit('pong');
  }

  of(type: string): Record<string, unknown>[] {
    return this.sent.filter((message) => message.type === type);
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
};

const say = (socket: FakeSocket, message: Record<string, unknown>) =>
  socket.emit('message', Buffer.from(JSON.stringify(message)));

/** A promise that rejects and says whether the caller attached a `catch` to it. */
const failing = () => {
  const state = { caught: false };
  const failure = Promise.reject(new Error('database down'));
  failure.catch(() => undefined);
  const promise = Object.assign(failure.then(), {
    catch: () => {
      state.caught = true;
      return Promise.resolve();
    },
  });
  promise.then(undefined, () => undefined);
  return { promise, state };
};

function setup() {
  const tickets = new Map<string, LiveTicketPayload>();
  let hooks: LiveRoomHooks | undefined;
  const live = {
    registerRoomHooks: (value: LiveRoomHooks) => {
      hooks = value;
    },
    redeemTicket: vi.fn((token: string) => tickets.get(token) ?? null),
    admit: vi.fn(async () => 'ok' as const),
    wasClosed: vi.fn(() => false),
    endFromGateway: vi.fn(async () => undefined),
    syncViewerCount: vi.fn(async () => undefined),
    blockViewerFromLive: vi.fn(async () => undefined),
    kickFromSfu: vi.fn(async () => undefined),
    commentsOn: vi.fn<(streamId: string) => Promise<boolean | null>>(async () => true),
    storeCommentsOn: vi.fn(async () => undefined),
    blockedAmong: vi.fn<(userId: string, ids: string[]) => Promise<Set<string>>>(
      async () => new Set<string>(),
    ),
  };
  // The people on camera: the list a test changes (the same instance until it does).
  const stageState: { guests: OpenGuest[]; emit: (event: GuestEvent) => void } = {
    guests: [],
    emit: () => undefined,
  };
  const guests = {
    onEvent: vi.fn((listener: (event: GuestEvent) => void) => {
      stageState.emit = listener;
    }),
    current: vi.fn(async () => stageState.guests),
    go: vi.fn(),
    endTurn: vi.fn(async () => true),
    endTurnById: vi.fn(async () => true),
  };
  // The host's hidden words: none unless a test says so. `added` is the room's ear for a POST.
  const hiddenState: { added: (userId: string) => void } = { added: () => undefined };
  const hiddenWords = {
    onAdded: vi.fn((listener: (userId: string) => void) => {
      hiddenState.added = listener;
    }),
    hasAny: vi.fn<(userId: string) => Promise<boolean>>(async () => false),
    matches: vi.fn<(hostId: string, text: string) => Promise<boolean>>(async () => false),
  };
  const gateway = new SwipeLiveGateway(
    { httpAdapter: undefined } as unknown as HttpAdapterHost,
    { swipeOrigins: [], isProduction: false } as unknown as AppConfigService,
    live as unknown as SwipeLiveService,
    new SwipeLiveStageService(guests as unknown as SwipeLiveGuestService),
    hiddenWords as unknown as SwipeLiveHiddenWordsService,
  );
  gateway.onApplicationBootstrap();

  const connect = async (
    payload: Omit<LiveTicketPayload, 'expiresAt' | 'streamId' | 'verified'> & { streamId?: string },
    v?: number,
  ) => {
    const socket = new FakeSocket();
    (
      gateway as unknown as {
        onConnection: (socket: FakeSocket, request: Partial<IncomingMessage>) => void;
      }
    ).onConnection(socket, { headers: {}, socket: { remoteAddress: '10.0.0.1' } } as never);
    const ticket = `ticket-${tickets.size}-xxxxxxxxxxxxxxxxxxxx`;
    tickets.set(ticket, {
      ...payload,
      streamId: payload.streamId ?? STREAM,
      verified: false,
      expiresAt: Date.now() + 1e6,
    });
    socket.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'auth', ticket, ...(v ? { v } : {}) })),
    );
    await flush();
    return socket;
  };
  const host = (v?: number) =>
    connect({ userId: HOST, hostId: HOST, role: 'host', nickname: 'host' }, v);
  const viewer = (userId: string, streamId = STREAM, v?: number) =>
    connect({ userId, hostId: HOST, role: 'viewer', nickname: userId, streamId }, v);
  /** A viewer of the new protocol (`auth.v` 2), whose ticket says whether it is a first join. */
  const viewer2 = (userId: string, firstJoin = false) =>
    connect({ userId, hostId: HOST, role: 'viewer', nickname: userId, sfu: true, firstJoin }, 2);

  return {
    gateway,
    live,
    guests,
    hiddenWords,
    hiddenState,
    stageState,
    hooks: () => hooks!,
    host,
    viewer,
    viewer2,
    connect,
    say,
  };
}

const blocked = (t: ReturnType<typeof setup>, userId: string, others: string[]) =>
  // As the database: only the people it is asked about, and a block holds both ways.
  t.live.blockedAmong.mockImplementation(async (id: string, ids: string[]) => {
    if (id === userId) return new Set(others.filter((other) => ids.includes(other)));
    return new Set(others.includes(id) && ids.includes(userId) ? [userId] : []);
  });

describe('SwipeLiveGateway', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes every socket with 1012 Service restart when the API shuts down', async () => {
    const t = setup();
    const close = vi.fn();
    const terminate = vi.fn();
    (t.gateway as unknown as { wss: unknown }).wss = {
      clients: new Set([{ close, terminate }]),
      close: vi.fn(),
    };
    t.gateway.onModuleDestroy();
    expect(close).toHaveBeenCalledWith(1012, 'Service restart');
    expect(terminate).not.toHaveBeenCalled();
  });

  it('handles the failure of ending the Live, from the host message and from the grace timer', async () => {
    const t = setup();
    const message = failing();
    t.live.endFromGateway.mockReturnValue(message.promise as never);
    const host = await t.host();
    t.say(host, { type: 'end' });
    await flush();
    expect(t.live.endFromGateway).toHaveBeenCalledTimes(1);
    expect(message.state.caught).toBe(true);

    const second = setup();
    const timer = failing();
    second.live.endFromGateway.mockReturnValue(timer.promise as never);
    const away = await second.host();
    away.close();
    await vi.advanceTimersByTimeAsync(LIVE_HOST_GRACE_MS + 10);
    await flush();
    expect(second.live.endFromGateway).toHaveBeenCalledTimes(1);
    expect(timer.state.caught).toBe(true);
  });

  it('does not rebuild a room for a Live that closed while the ticket was being checked', async () => {
    const t = setup();
    t.live.wasClosed.mockReturnValue(true);
    const viewer = await t.viewer('v1');
    expect(viewer.of('ended')).toEqual([{ type: 'ended', reason: 'ended' }]);
    expect(viewer.closedWith).toBe(1000);
    expect(t.hooks().rooms()).toEqual([]);
  });

  it('answers a refused admission with ended and creates no room', async () => {
    const t = setup();
    t.live.admit.mockResolvedValue('standing' as never);
    const viewer = await t.viewer('v1');
    expect(viewer.of('ended')).toEqual([{ type: 'ended', reason: 'standing' }]);
    expect(t.hooks().rooms()).toEqual([]);
  });

  it('closes the host room and the viewer sockets when an account loses its standing', async () => {
    const t = setup();
    const host = await t.host();
    const v1 = await t.viewer('v1');
    const v2 = await t.viewer('v2');

    t.hooks().dropViewers(new Set(['v1']), 'standing');
    expect(v1.of('ended')).toEqual([{ type: 'ended', reason: 'standing' }]);
    expect(v1.readyState).toBe(CLOSED);
    expect(host.of('viewer-left')).toHaveLength(1);
    expect(v2.readyState).toBe(OPEN);

    const info = t.hooks().forceEnd(STREAM, 'suspended');
    expect(host.of('ended')).toEqual([{ type: 'ended', reason: 'suspended' }]);
    expect(host.readyState).toBe(CLOSED);
    expect(v2.of('ended')).toEqual([{ type: 'ended', reason: 'suspended' }]);
    expect([...(info?.attendees ?? [])].toSorted()).toEqual(['v1', 'v2']);
    expect(t.hooks().rooms()).toEqual([]);
    expect(t.hooks().forceEnd(STREAM, 'suspended')).toBeNull();
  });

  it('a person watches one Live at a time: joining another closes their socket in the first', async () => {
    const t = setup();
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const hostA = await t.host();
    await t.connect({
      userId: 'host-b',
      hostId: 'host-b',
      role: 'host',
      nickname: 'b',
      streamId: OTHER,
    });
    const first = await t.viewer('v1');
    const stay = await t.viewer('v2');
    expect(hostA.of('viewer-joined')).toHaveLength(2);

    const second = await t.viewer('v1', OTHER);
    expect(first.closedWith).toBe(4009);
    expect(hostA.of('viewer-left')).toHaveLength(1);
    expect(stay.readyState).toBe(OPEN);
    expect(second.readyState).toBe(OPEN);
    const rooms = t.hooks().rooms();
    expect(rooms.find((room) => room.streamId === STREAM)?.viewerUserIds).toEqual(['v2']);
    expect(rooms.find((room) => room.streamId === OTHER)?.viewerUserIds).toEqual(['v1']);
    expect(t.hooks().viewerCount()).toBe(2);
  });

  it('lets 8 viewers in and answers ROOM_FULL to the 9th', async () => {
    const t = setup();
    await t.host();
    const inside = [];
    for (let i = 0; i < 8; i += 1) inside.push(await t.viewer(`v${i}`));
    expect(inside.every((socket) => socket.readyState === OPEN)).toBe(true);
    const ninth = await t.viewer('v8');
    expect(ninth.of('error')).toEqual([{ type: 'error', code: 'ROOM_FULL' }]);
    expect(ninth.closedWith).toBe(4008);
  });

  it('SFU Live: the host socket dropping does not end the Live (the media decides), the mesh one does', async () => {
    const sfu = setup();
    const away = await sfu.connect({
      userId: HOST,
      hostId: HOST,
      role: 'host',
      nickname: 'host',
      sfu: true,
    });
    away.close();
    await vi.advanceTimersByTimeAsync(LIVE_HOST_GRACE_MS * 4);
    await flush();
    expect(sfu.live.endFromGateway).not.toHaveBeenCalled();

    const mesh = setup();
    (await mesh.host()).close();
    await vi.advanceTimersByTimeAsync(LIVE_HOST_GRACE_MS + 10);
    await flush();
    expect(mesh.live.endFromGateway).toHaveBeenCalledTimes(1);
  });

  it('SFU Live: no 8-viewer room cap (the capacity is the server, checked at the token)', async () => {
    const t = setup();
    await t.connect({ userId: HOST, hostId: HOST, role: 'host', nickname: 'host', sfu: true });
    const sockets = [];
    for (let i = 0; i < 10; i += 1) {
      sockets.push(
        await t.connect({
          userId: `v${i}`,
          hostId: HOST,
          role: 'viewer',
          nickname: `v${i}`,
          sfu: true,
        }),
      );
    }
    expect(sockets.every((socket) => socket.readyState === OPEN)).toBe(true);
  });

  it('a big room hears its viewer count at once, those of the same instant together', async () => {
    const t = setup();
    const host = await t.connect({
      userId: HOST,
      hostId: HOST,
      role: 'host',
      nickname: 'host',
      sfu: true,
    });
    const join = (i: number) =>
      t.connect({ userId: `v${i}`, hostId: HOST, role: 'viewer', nickname: `v${i}`, sfu: true });
    for (let i = 0; i < 20; i += 1) await join(i);
    const counts = () => host.of('viewers').map((message) => message.count);
    expect(counts()).toHaveLength(20);

    for (let i = 20; i < 40; i += 1) await join(i);
    expect(counts()).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(100);
    expect(counts()).toHaveLength(21);
    expect(counts().at(-1)).toBe(40);
    // Then one more join goes out with no wait, and one that leaves too.
    await vi.advanceTimersByTimeAsync(100);
    const last = await join(40);
    expect(counts().at(-1)).toBe(41);
    await vi.advanceTimersByTimeAsync(100);
    last.close();
    expect(counts().at(-1)).toBe(40);
  });

  it('a viewer whose phone or network is gone stops counting within ten seconds', async () => {
    const t = setup();
    const host = await t.host();
    const here = await t.viewer('here');
    const gone = await t.viewer('gone');
    // The gateway of these tests has no server: its heartbeat is started here.
    const { pingAll } = t.gateway as unknown as { pingAll: () => void };
    setInterval(() => pingAll.call(t.gateway), HEARTBEAT_MS);
    const count = () => host.of('viewers').at(-1)!.count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count()).toBe(2);
    gone.answers = false;
    host.answers = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gone.closedWith).toBe(1006);
    expect(count()).toBe(1);
    expect(here.of('viewers').at(-1)!.count).toBe(1);
    expect(host.closedWith).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(host.closedWith).toBe(1006);
  });

  it('a pause of the API is not the silence of everybody', async () => {
    const t = setup();
    const { pingAll } = t.gateway as unknown as { pingAll: () => void };
    pingAll.call(t.gateway);
    const viewer = await t.viewer('v1');
    expect(viewer.of('beat')).toHaveLength(0);
    // The process stops: the next round comes late, with the answers still in line.
    vi.setSystemTime(Date.now() + HEARTBEAT_MS + 10_000);
    pingAll.call(t.gateway);
    expect(viewer.closedWith).toBeNull();
    expect(viewer.of('beat')).toHaveLength(1);
  });

  it('the host of a big room gets each count at once and the names once a second', async () => {
    const t = setup();
    const host = await t.connect({
      userId: HOST,
      hostId: HOST,
      role: 'host',
      nickname: 'host',
      sfu: true,
    });
    const join = (i: number) =>
      t.connect({ userId: `v${i}`, hostId: HOST, role: 'viewer', nickname: `v${i}`, sfu: true });
    for (let i = 0; i < 20; i += 1) await join(i);
    const last = () => host.of('viewers').at(-1) as { count: number; list?: unknown[] };
    expect(last().list).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(200);
    await join(20);
    expect(last()).toEqual({ type: 'viewers', count: 21 });
    await vi.advanceTimersByTimeAsync(200);
    await join(21);
    expect(last()).toEqual({ type: 'viewers', count: 22 });
    await vi.advanceTimersByTimeAsync(700);
    expect(last().list).toHaveLength(22);
  });

  it('writes one count at a time, and the last one last', async () => {
    const t = setup();
    await t.host();
    await flush();
    t.live.syncViewerCount.mockClear();
    const waiting: (() => void)[] = [];
    t.live.syncViewerCount.mockImplementation(
      () => new Promise<undefined>((resolve) => waiting.push(() => resolve(undefined))),
    );
    await t.viewer('a');
    await t.viewer('b');
    const c = await t.viewer('c');
    c.close();
    expect(t.live.syncViewerCount.mock.calls).toEqual([[STREAM, 1]]);
    waiting[0]!();
    await flush();
    expect(t.live.syncViewerCount.mock.calls).toEqual([
      [STREAM, 1],
      [STREAM, 2],
    ]);
    waiting[1]!();
    await flush();
    expect(waiting).toHaveLength(2);
  });

  it('limits the sockets of an address without a ticket, not the people behind it', async () => {
    const t = setup();
    const pending = () =>
      (t.gateway as unknown as { pendingPerIp: Map<string, number> }).pendingPerIp.get('10.0.0.1');
    const open = () => {
      const socket = new FakeSocket();
      (
        t.gateway as unknown as {
          onConnection: (socket: FakeSocket, request: Partial<IncomingMessage>) => void;
        }
      ).onConnection(socket, { headers: {}, socket: { remoteAddress: '10.0.0.1' } } as never);
      return socket;
    };
    const silent = open();
    open();
    expect(pending()).toBe(2);
    const people = [];
    for (let i = 0; i < 12; i += 1) people.push(await t.viewer(`v${i}`, STREAM));
    expect(pending()).toBe(2);
    // Closing counts once, whether or not a ticket was shown.
    people[0]!.close();
    silent.close();
    expect(pending()).toBe(1);
  });

  it('SFU Live: a kick is also stored and sent to the SFU; a mesh kick is not', async () => {
    const sfu = setup();
    const hostSocket = await sfu.connect({
      userId: HOST,
      hostId: HOST,
      role: 'host',
      nickname: 'host',
      sfu: true,
    });
    await sfu.connect({
      userId: 'v1',
      hostId: HOST,
      role: 'viewer',
      nickname: 'v1',
      sfu: true,
    });
    const joined = hostSocket.of('viewer-joined')[0] as { viewerId: string };
    sfu.say(hostSocket, { type: 'kick', viewerId: joined.viewerId });
    await flush();
    expect(sfu.live.kickFromSfu).toHaveBeenCalledWith(STREAM, 'v1');

    const mesh = setup();
    const meshHost = await mesh.host();
    await mesh.viewer('v1');
    const meshJoined = meshHost.of('viewer-joined')[0] as { viewerId: string };
    mesh.say(meshHost, { type: 'kick', viewerId: meshJoined.viewerId });
    await flush();
    expect(mesh.live.kickFromSfu).not.toHaveBeenCalled();
  });

  it('tells a (re)connecting host who is already watching, with ready and a viewer-joined each', async () => {
    const t = setup();
    const first = await t.host();
    await t.viewer('v1');
    first.close();
    const again = await t.host();
    const ready = again.of('ready')[0] as { viewers: { nickname: string }[] };
    expect(ready.viewers.map((v) => v.nickname)).toEqual(['v1']);
    expect(again.of('viewer-joined')).toHaveLength(1);
  });

  it('does not deliver a comment or a reaction between two viewers with a block', async () => {
    const t = setup();
    const host = await t.host();
    const a = await t.viewer('a');
    t.live.blockedAmong.mockImplementation(async (userId: string) =>
      userId === 'b' ? new Set(['a']) : new Set<string>(),
    );
    const b = await t.viewer('b');
    const c = await t.viewer('c');

    t.say(a, { type: 'comment', text: 'hello everyone' });
    t.say(a, { type: 'react', kind: 'FIRE' });
    await vi.advanceTimersByTimeAsync(400);
    expect(host.of('comment')).toHaveLength(1);
    expect(c.of('comment')).toHaveLength(1);
    expect(a.of('comment')).toHaveLength(1);
    expect(b.of('comment')).toHaveLength(0);
    // A reaction of an old page is a heart: not to the sender, not to the person with a block.
    expect(host.of('react')).toHaveLength(1);
    expect(c.of('react')).toHaveLength(1);
    expect(a.of('react')).toHaveLength(0);
    expect(b.of('react')).toHaveLength(0);

    t.say(b, { type: 'comment', text: 'and me' });
    await flush();
    expect(a.of('comment')).toHaveLength(1);
    expect(c.of('comment')).toHaveLength(2);
  });

  it('ignores a comment or a reaction until the viewer is admitted (its blocks are loaded)', async () => {
    const t = setup();
    const host = await t.host();
    await t.viewer('a');
    const pending: ((value: Set<string>) => void)[] = [];
    t.live.blockedAmong.mockImplementation(
      () => new Promise<Set<string>>((resolve) => pending.push(resolve)),
    );
    const b = await t.viewer('b');
    expect(b.of('ready')).toHaveLength(0);

    t.say(b, { type: 'comment', text: 'too early' });
    t.say(b, { type: 'react', kind: 'FIRE' });
    await flush();
    expect(host.of('comment')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(host.of('react')).toHaveLength(0);

    pending.forEach((resolve) => resolve(new Set()));
    await flush();
    expect(b.of('ready')).toHaveLength(1);
    t.say(b, { type: 'comment', text: 'now it counts' });
    await flush();
    expect(host.of('comment')).toHaveLength(1);
  });

  it('asks for the blocks of a newcomer once, and the later of two sees the earlier', async () => {
    const t = setup();
    await t.host();
    await t.viewer('a');
    t.live.blockedAmong.mockClear();
    t.live.blockedAmong.mockImplementation(async (_userId: string, ids: string[]) =>
      ids.includes('a') ? new Set(['a']) : new Set<string>(),
    );
    const b = await t.viewer('b');
    expect(t.live.blockedAmong).toHaveBeenCalledTimes(1);
    expect(b.of('ready')).toHaveLength(1);
  });

  it('applies a block made while both are in the room', async () => {
    const t = setup();
    await t.host();
    const a = await t.viewer('a');
    const b = await t.viewer('b');
    t.hooks().handleBlock('a', 'b');
    t.say(a, { type: 'comment', text: 'hello there' });
    await flush();
    expect(b.of('comment')).toHaveLength(0);
  });

  it('records attendees for the room life and the count of viewers', async () => {
    const t = setup();
    await t.host();
    await t.viewer('a');
    expect(t.hooks().attendedBy(STREAM, 'a')).toBe(true);
    expect(t.hooks().attendedBy(STREAM, 'zz')).toBe(false);
    expect(t.hooks().viewerCount()).toBe(1);
    t.hooks().dropViewers(new Set(['a']), 'standing');
    expect(t.hooks().attendedBy(STREAM, 'a')).toBe(true);
    expect(t.hooks().viewerCount()).toBe(0);
  });

  describe('the room of protocol 2', () => {
    it('answers ready with the version, the pin and the switch only to a page that asked for it', async () => {
      const t = setup();
      const host = await t.host(2);
      const old = await t.viewer('old');
      const fresh = await t.viewer('new', STREAM, 2);
      expect(host.of('ready')[0]).toMatchObject({ v: 2, pinned: null, commentsOn: true });
      expect(fresh.of('ready')[0]).toMatchObject({ v: 2, pinned: null, commentsOn: true });
      const oldReady = old.of('ready')[0]!;
      expect(oldReady).not.toHaveProperty('v');
      expect(oldReady).not.toHaveProperty('pinned');
      expect(oldReady).not.toHaveProperty('commentsOn');
    });

    it('gathers the hearts of a window into one message per recipient, without names or blocks', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      blocked(t, 'b', ['a']);
      const b = await t.viewer('b', STREAM, 2);
      t.live.blockedAmong.mockImplementation(async () => new Set<string>());
      const c = await t.viewer('c', STREAM, 2);

      t.say(a, { type: 'hearts', n: 3 });
      t.say(c, { type: 'hearts', n: 2 });
      await vi.advanceTimersByTimeAsync(299);
      expect(host.of('hearts')).toEqual([]);
      await vi.advanceTimersByTimeAsync(2);
      expect(host.of('hearts')).toEqual([{ type: 'hearts', n: 5 }]);
      expect(a.of('hearts')).toEqual([{ type: 'hearts', n: 2 }]);
      expect(b.of('hearts')).toEqual([{ type: 'hearts', n: 2 }]);
      expect(c.of('hearts')).toEqual([{ type: 'hearts', n: 3 }]);
    });

    it('drops the hearts past 5 messages a second without an error and ignores the host and bad sizes', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      for (let i = 0; i < 8; i += 1) t.say(a, { type: 'hearts', n: 1 });
      t.say(host, { type: 'hearts', n: 9 });
      t.say(a, { type: 'hearts', n: 21 });
      await vi.advanceTimersByTimeAsync(400);
      expect(host.of('hearts')).toEqual([{ type: 'hearts', n: 5 }]);
      // The host's own 9 were not counted: the sender sees nobody's hearts.
      expect(a.of('hearts')).toEqual([]);
      expect(a.of('error').map((e) => e.code)).toEqual(['BAD_MESSAGE']);
    });

    it('leaves no timer in a room with no hearts and none after the room ends', async () => {
      const t = setup();
      await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const idle = vi.getTimerCount();
      t.say(a, { type: 'hearts', n: 1 });
      expect(vi.getTimerCount()).toBe(idle + 1);
      await vi.advanceTimersByTimeAsync(400);
      expect(vi.getTimerCount()).toBe(idle);
      t.say(a, { type: 'hearts', n: 1 });
      t.hooks().forceEnd(STREAM, 'ended');
      expect(vi.getTimerCount()).toBeLessThan(idle);
    });

    it('counts a reaction of an old page as one heart and shows an old page up to 5 nameless hearts', async () => {
      const t = setup();
      const host = await t.host(2);
      const old = await t.viewer('old');
      const fresh = await t.viewer('fresh', STREAM, 2);
      t.say(old, { type: 'react', kind: 'LAUGH' });
      t.say(fresh, { type: 'hearts', n: 20 });
      await vi.advanceTimersByTimeAsync(400);
      expect(host.of('hearts')).toEqual([{ type: 'hearts', n: 21 }]);
      expect(fresh.of('hearts')).toEqual([{ type: 'hearts', n: 1 }]);
      expect(old.of('hearts')).toEqual([]);
      const seen = old.of('react');
      expect(seen).toHaveLength(5);
      expect(seen.every((r) => r.from === '' && r.kind === 'HEART')).toBe(true);
    });

    it('announces a first join at once, then the joins of a window as one line, never to the newcomer', async () => {
      const t = setup();
      const host = await t.host(2);
      const first = await t.viewer2('ana', true);
      expect(host.of('joined')).toEqual([{ type: 'joined', names: ['ana'], others: 0 }]);
      expect(first.of('joined')).toEqual([]);

      const [luis, sam, kim, joe] = [
        await t.viewer2('luis', true),
        await t.viewer2('sam', true),
        await t.viewer2('kim', true),
        await t.viewer2('joe', true),
      ];
      expect(host.of('joined')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(host.of('joined')[1]).toEqual({
        type: 'joined',
        names: ['luis', 'sam', 'kim'],
        others: 1,
      });
      expect(first.of('joined')[0]).toEqual({
        type: 'joined',
        names: ['luis', 'sam', 'kim'],
        others: 1,
      });
      expect(luis.of('joined')[0]).toEqual({
        type: 'joined',
        names: ['sam', 'kim', 'joe'],
        others: 0,
      });
      expect(joe.of('joined')[0]).toEqual({
        type: 'joined',
        names: ['luis', 'sam', 'kim'],
        others: 0,
      });
      void sam;
      void kim;
    });

    it('opens no join window in a quiet room and the next window after a gathered line', async () => {
      const t = setup();
      const host = await t.host(2);
      const idle = vi.getTimerCount();
      await t.viewer2('a', true);
      await vi.advanceTimersByTimeAsync(1_100);
      expect(vi.getTimerCount()).toBe(idle + 0);
      await t.viewer2('b', true);
      expect(host.of('joined')).toHaveLength(2);
    });

    it('does not announce a reconnection, a second tab or a return, and announces the first join of an old page to new pages only', async () => {
      const t = setup();
      const host = await t.host(2);
      await t.viewer2('a', false);
      const mesh = await t.viewer('m', STREAM, 2);
      expect(host.of('joined')).toEqual([{ type: 'joined', names: ['m'], others: 0 }]);
      mesh.close();
      await t.viewer('m', STREAM, 2);
      await t.viewer('m', STREAM, 2);
      const old = await t.viewer('old');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(host.of('joined')).toEqual([
        { type: 'joined', names: ['m'], others: 0 },
        { type: 'joined', names: ['old'], others: 0 },
      ]);
      expect(old.of('joined')).toEqual([]);
    });

    it('keeps a person with a block out of the line and sends nothing when the line is empty', async () => {
      const t = setup();
      const host = await t.host(2);
      await t.viewer2('a', false);
      blocked(t, 'b', ['a']);
      const b = await t.connect(
        { userId: 'b', hostId: HOST, role: 'viewer', nickname: 'b', sfu: true, firstJoin: true },
        2,
      );
      const a = [...t.hooks().rooms()][0]!;
      expect(a.viewerUserIds).toContain('b');
      expect(host.of('joined')).toEqual([{ type: 'joined', names: ['b'], others: 0 }]);
      expect(b.of('joined')).toEqual([]);
      t.live.blockedAmong.mockImplementation(async () => new Set<string>());
      const c = await t.viewer2('c', true);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(c.of('joined')).toEqual([]);
    });

    it('keeps the waiting join and hearts of someone who left from a newcomer with a block', async () => {
      const t = setup();
      const host = await t.host(2);
      await t.viewer2('c', true);
      const ana = await t.viewer2('ana', true);
      t.say(ana, { type: 'hearts', n: 7 });
      ana.close();
      blocked(t, 'b', ['ana']);
      const b = await t.viewer2('b', false);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(host.of('joined')[1]).toEqual({ type: 'joined', names: ['ana'], others: 0 });
      expect(host.of('hearts')).toEqual([{ type: 'hearts', n: 7 }]);
      expect(b.of('joined')).toEqual([]);
      expect(b.of('hearts')).toEqual([]);
    });

    it('announces no waiting join and shows no waiting hearts of an account out of standing', async () => {
      const t = setup();
      const host = await t.host(2);
      await t.viewer2('c', true);
      const ana = await t.viewer2('ana', true);
      t.say(ana, { type: 'hearts', n: 7 });
      t.hooks().dropViewers(new Set(['ana']), 'standing');
      await vi.advanceTimersByTimeAsync(1_001);
      expect(host.of('joined')).toHaveLength(1);
      expect(host.of('hearts')).toEqual([]);
    });

    it('lets nobody in who has a block with the host, also when the room was not there to hear of it', async () => {
      const t = setup();
      blocked(t, 'a', [HOST]);
      const a = await t.viewer2('a', true);
      expect(a.of('ready')).toEqual([]);
      expect(a.of('ended')).toEqual([{ type: 'ended', reason: 'blocked' }]);
      expect(t.hooks().viewerCount()).toBe(0);
    });

    it('does not pin again a comment of a person who was removed or has a block with the host', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const b = await t.viewer('b', STREAM, 2);
      const c = await t.viewer('c', STREAM, 2);
      t.say(a, { type: 'comment', text: 'from a' });
      t.say(b, { type: 'comment', text: 'from b' });
      await flush();
      const [fromA, fromB] = host.of('comment') as { id: string }[];
      t.hooks().handleBlock('a', HOST);
      t.say(host, {
        type: 'kick',
        viewerId: (host.of('viewer-joined')[1] as { viewerId: string }).viewerId,
      });
      t.say(host, { type: 'pin', commentId: fromA!.id });
      t.say(host, { type: 'pin', commentId: fromB!.id });
      expect(host.of('error')).toEqual([
        { type: 'error', code: 'COMMENT_GONE' },
        { type: 'error', code: 'COMMENT_GONE' },
      ]);
      expect(c.of('pinned')).toEqual([]);
    });

    it('pins a comment for everybody, per recipient, and ends it on unpin, replace, kick and end', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      blocked(t, 'b', ['a']);
      const b = await t.viewer('b', STREAM, 2);
      t.live.blockedAmong.mockImplementation(async () => new Set<string>());
      const c = await t.viewer('c', STREAM, 2);
      t.say(a, { type: 'comment', text: 'first' });
      t.say(c, { type: 'comment', text: 'second' });
      await flush();
      const [first, second] = host.of('comment') as { id: string }[];

      t.say(host, { type: 'pin', commentId: first!.id });
      expect(host.of('pinned')).toEqual([
        {
          type: 'pinned',
          comment: expect.objectContaining({
            id: first!.id,
            text: 'first',
            from: expect.any(Object),
          }),
        },
      ]);
      expect(c.of('pinned')).toHaveLength(1);
      expect(b.of('pinned')).toEqual([{ type: 'pinned', comment: null }]);

      // Whoever arrives later gets it in `ready`, as they may see it.
      const late = await t.viewer('late', STREAM, 2);
      expect((late.of('ready')[0] as { pinned: { text: string } }).pinned.text).toBe('first');
      expect(host.of('ready')).toHaveLength(1);

      t.say(host, { type: 'pin', commentId: second!.id });
      expect((host.of('pinned')[1] as { comment: { text: string } }).comment.text).toBe('second');
      t.say(host, { type: 'unpin' });
      expect(host.of('pinned')[2]).toEqual({ type: 'pinned', comment: null });

      t.say(host, { type: 'pin', commentId: second!.id });
      t.say(host, {
        type: 'kick',
        viewerId: (host.of('viewer-joined')[2] as { viewerId: string }).viewerId,
      });
      expect(host.of('pinned').at(-1)).toEqual({ type: 'pinned', comment: null });
      expect(host.of('pinned')).toHaveLength(5);
    });

    it('answers COMMENT_GONE for a comment that is not among the last ones, and ignores a viewer or an old page', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const oldHost = await t.connect({
        userId: 'x',
        hostId: 'x',
        role: 'host',
        nickname: 'x',
        streamId: '22222222-2222-4222-8222-222222222222',
      });
      t.say(host, { type: 'pin', commentId: '33333333-3333-4333-8333-333333333333' });
      expect(host.of('error')).toEqual([{ type: 'error', code: 'COMMENT_GONE' }]);
      t.say(a, { type: 'comment', text: 'hi' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      t.say(a, { type: 'pin', commentId: id });
      t.say(a, { type: 'comments', on: false });
      expect(host.of('pinned')).toEqual([]);
      expect(host.of('comments')).toEqual([]);
      void oldHost;
    });

    it('keeps a pin of a comment that left the last 30 and sends null to the new block of the author', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const b = await t.viewer('b', STREAM, 2);
      t.say(a, { type: 'comment', text: 'pinned one' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      t.say(host, { type: 'pin', commentId: id });
      for (let i = 0; i < 31; i += 1) {
        t.say(host, {
          type: 'comment',
          text: 'great stream',
        });
        await vi.advanceTimersByTimeAsync(2_100);
      }
      expect(
        t
          .hooks()
          .transcriptOf(STREAM)
          .some((line) => line.id === id),
      ).toBe(false);
      t.say(host, { type: 'pin', commentId: id });
      expect(host.of('error').at(-1)).toEqual({ type: 'error', code: 'COMMENT_GONE' });
      expect(b.of('pinned')).toHaveLength(1);

      t.hooks().handleBlock('a', 'b');
      expect(b.of('pinned').at(-1)).toEqual({ type: 'pinned', comment: null });
      expect(a.of('pinned')).toHaveLength(1);
      expect(host.of('pinned')).toHaveLength(1);
    });

    it('ends the pin when the host blocks its author and gives the transcript ids to reports', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      t.say(a, { type: 'comment', text: 'hello' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      expect(t.hooks().transcriptOf(STREAM)[0]).toMatchObject({ id, from: 'a', text: 'hello' });
      t.say(host, { type: 'pin', commentId: id });
      t.hooks().handleBlock(HOST, 'a');
      expect(host.of('pinned').at(-1)).toEqual({ type: 'pinned', comment: null });
    });

    it('hides the pin of someone who left from whoever has a block with them, before or since', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const c = await t.viewer('c', STREAM, 2);
      t.say(a, { type: 'comment', text: 'bye' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      a.close();
      blocked(t, 'b', ['a']);
      const b = await t.viewer('b', STREAM, 2);
      t.say(host, { type: 'pin', commentId: id });
      expect(b.of('pinned')).toEqual([{ type: 'pinned', comment: null }]);
      expect(c.of('pinned')).toHaveLength(1);
      b.close();
      const back = await t.viewer('b', STREAM, 2);
      expect(back.of('ready')[0]).toMatchObject({ pinned: null });

      t.hooks().handleBlock('c', 'a');
      expect(c.of('pinned').at(-1)).toEqual({ type: 'pinned', comment: null });
      expect(host.of('pinned')).toHaveLength(1);
    });

    it('takes down the pin of an account out of standing, also when it had left, and it cannot be pinned again', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      t.say(a, { type: 'comment', text: 'hello' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      t.say(host, { type: 'pin', commentId: id });
      a.close();
      t.hooks().dropViewers(new Set(['a']), 'standing');
      expect(host.of('pinned').at(-1)).toEqual({ type: 'pinned', comment: null });
      t.say(host, { type: 'pin', commentId: id });
      expect(host.of('error').at(-1)).toEqual({ type: 'error', code: 'COMMENT_GONE' });
      // The report still has the line.
      expect(t.hooks().transcriptOf(STREAM)).toHaveLength(1);
    });

    it('refuses comments while off, keeps the pin and the rest, stores the switch and tells everyone', async () => {
      const t = setup();
      const host = await t.host(2);
      const a = await t.viewer('a', STREAM, 2);
      const old = await t.viewer('old');
      t.say(a, { type: 'comment', text: 'before' });
      await flush();
      const id = (host.of('comment')[0] as { id: string }).id;
      t.say(host, { type: 'pin', commentId: id });

      t.say(host, { type: 'comments', on: false });
      await flush();
      expect(t.live.storeCommentsOn).toHaveBeenCalledWith(STREAM, HOST, false);
      expect(host.of('comments')).toEqual([{ type: 'comments', on: false }]);
      expect(a.of('comments')).toEqual([{ type: 'comments', on: false }]);
      expect(old.of('comments')).toEqual([]);

      t.say(a, { type: 'comment', text: 'late' });
      t.say(host, { type: 'comment', text: 'host too' });
      t.say(old, { type: 'comment', text: 'old page' });
      await flush();
      expect(a.of('error')).toEqual([{ type: 'error', code: 'COMMENTS_OFF' }]);
      expect(host.of('error')).toEqual([{ type: 'error', code: 'COMMENTS_OFF' }]);
      expect(old.of('error')).toEqual([{ type: 'error', code: 'COMMENTS_OFF' }]);
      expect(host.of('comment')).toHaveLength(1);
      expect(t.hooks().transcriptOf(STREAM)).toHaveLength(1);
      expect(host.of('pinned').at(-1)).toMatchObject({ comment: { id } });

      const later = await t.viewer('later', STREAM, 2);
      expect(later.of('ready')[0]).toMatchObject({ commentsOn: false });
      t.say(a, { type: 'hearts', n: 1 });
      await vi.advanceTimersByTimeAsync(400);
      expect(host.of('hearts')).toEqual([{ type: 'hearts', n: 1 }]);

      t.say(host, { type: 'comments', on: true });
      t.say(a, { type: 'comment', text: 'open again' });
      await flush();
      expect(host.of('comment')).toHaveLength(2);
    });

    it('opens a room with the stored switch, and a reconnected host gets it back in ready', async () => {
      const t = setup();
      t.live.commentsOn.mockResolvedValue(false);
      const host = await t.host(2);
      expect(host.of('ready')[0]).toMatchObject({ commentsOn: false });
      const again = await t.host(2);
      expect(host.closedWith).toBe(4009);
      expect(again.of('ready')[0]).toMatchObject({ commentsOn: false, pinned: null });
      expect(t.live.commentsOn).toHaveBeenCalledTimes(1);
    });

    it('answers ended and makes no room when the Live is not on air at the stored read', async () => {
      const t = setup();
      t.live.commentsOn.mockResolvedValue(null);
      const host = await t.host(2);
      expect(host.of('ended')).toEqual([{ type: 'ended', reason: 'ended' }]);
      expect(t.hooks().rooms()).toEqual([]);
    });
  });
});

const hostOf = (t: ReturnType<typeof setup>, v: number | undefined) =>
  t.connect({ userId: HOST, hostId: HOST, role: 'host', nickname: 'host', sfu: true }, v);
const personOf = (t: ReturnType<typeof setup>, userId: string, v: number | undefined) =>
  t.connect({ userId, hostId: HOST, role: 'viewer', nickname: userId, sfu: true }, v);
const guestRow = (userId: string, slot = 1): OpenGuest => ({
  id: `row-${userId}`,
  userId,
  slot,
  startedAt: new Date(),
  nickname: userId,
  verified: false,
});

describe('SwipeLiveGateway: the stage (protocol 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const STAGE_TYPES = ['guests', 'guest-you', 'guest-asks'];
  const stageMessages = (socket: FakeSocket) =>
    socket.sent.filter(
      (m) => STAGE_TYPES.includes(m.type as string) || (m.type === 'joined' && 'stage' in m),
    );

  it('pages of protocol 1 and 2 get exactly what they get today, whatever the stage does', async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    const v1 = await personOf(t, 'one', undefined);
    const v2 = await personOf(t, 'two', 2);
    const v3 = await personOf(t, 'three', 3);
    t.stageState.guests = [guestRow('g1')];
    t.stageState.emit({ kind: 'changed', streamId: STREAM });
    t.stageState.emit({ kind: 'went-on', streamId: STREAM, userId: 'g1', nickname: 'g1' });
    t.stageState.emit({
      kind: 'turn-ended',
      streamId: STREAM,
      userId: 'g1',
      nickname: 'g1',
      why: 'left',
      line: true,
    });
    await flush();
    expect(stageMessages(v1)).toEqual([]);
    expect(stageMessages(v2)).toEqual([]);
    expect(v1.of('ready')[0]).not.toHaveProperty('v');
    expect(v1.of('ready')[0]).not.toHaveProperty('guests');
    expect(v2.of('ready')[0]).toMatchObject({ v: 2 });
    expect(v2.of('ready')[0]).not.toHaveProperty('guests');
    expect(stageMessages(v3).length).toBeGreaterThan(0);
    expect(stageMessages(host).length).toBeGreaterThan(0);
  });

  it('ready for a v3 host, viewer and guest', async () => {
    const t = setup();
    t.stageState.guests = [guestRow('g1')];
    const host = await hostOf(t, 3);
    const viewer = await personOf(t, 'vic', 3);
    const guest = await personOf(t, 'g1', 3);
    expect(host.of('ready')[0]).toMatchObject({
      v: 3,
      guests: { open: true, on: [{ nickname: 'g1', slot: 1, id: 'row-g1', viewerId: null }] },
      guestAsks: { asks: [], more: 0, invited: [] },
    });
    expect(viewer.of('ready')[0]).toMatchObject({
      v: 3,
      guestYou: { state: 'viewer' },
      guests: { open: true },
    });
    // Only the host sees the row and the socket's id.
    const seen = (viewer.of('ready')[0]!.guests as { on: object[] }).on[0]!;
    expect(seen).not.toHaveProperty('id');
    expect(seen).not.toHaveProperty('viewerId');
    expect(guest.of('ready')[0]).toMatchObject({ guestYou: { state: 'guest' } });
  });

  it("the host list carries canGuest per page, and a guest's row and socket id", async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    await personOf(t, 'old', 2);
    await personOf(t, 'new', 3);
    t.stageState.guests = [guestRow('new')];
    t.stageState.emit({ kind: 'changed', streamId: STREAM });
    await flush();
    const joinedIds = Object.fromEntries(
      host.of('viewer-joined').map((m) => [m.nickname as string, m.viewerId as string]),
    );
    const guests = host.of('guests').at(-1) as { on: { id: string; viewerId: string }[] };
    expect(guests.on[0]).toMatchObject({ id: 'row-new', viewerId: joinedIds.new });

    // A host who joins after them reads the same in its ready.
    const later = setup();
    await personOf(later, 'old', 2);
    await personOf(later, 'new', 3);
    const ready = (await hostOf(later, 3)).of('ready')[0] as {
      viewers: { nickname: string; canGuest: boolean }[];
    };
    expect(ready.viewers.map((p) => [p.nickname, p.canGuest])).toEqual([
      ['old', false],
      ['new', true],
    ]);
  });

  it('a v2 host has no stage: a v3 viewer asking is refused and canGuest is not sent', async () => {
    const t = setup();
    const host = await hostOf(t, 2);
    const viewer = await personOf(t, 'vic', 3);
    t.say(viewer, { type: 'guest-ask' });
    await flush();
    expect(viewer.of('error')).toContainEqual(expect.objectContaining({ code: 'GUEST_REFUSED' }));
    expect(host.of('ready')[0]).not.toHaveProperty('guests');
  });

  it('who may send what: a viewer cannot invite, accept, decline or take off; the host cannot ask; a v2 page cannot do any', async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    const viewer = await personOf(t, 'vic', 3);
    const old = await personOf(t, 'old', 2);
    const viewerId = (host.of('viewer-joined')[0] as { viewerId: string }).viewerId;
    for (const type of ['guest-invite', 'guest-accept', 'guest-decline']) {
      t.say(viewer, { type, viewerId });
    }
    t.say(viewer, { type: 'guest-off', id: '22222222-2222-4222-8222-222222222222' });
    t.say(host, { type: 'guest-ask' });
    t.say(host, { type: 'guest-go' });
    t.say(old, { type: 'guest-ask' });
    await flush();
    expect(t.guests.endTurnById).not.toHaveBeenCalled();
    expect(t.guests.go).not.toHaveBeenCalled();
    expect(host.of('guest-asks')).toEqual([]);
    expect(viewer.of('guest-you').filter((m) => m.state !== 'viewer')).toEqual([]);
    expect(old.of('error')).toEqual([]);
  });

  it('a viewer asks and the host sees it; the host\'s "off" names the row', async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    const viewer = await personOf(t, 'vic', 3);
    t.say(viewer, { type: 'guest-ask' });
    await flush();
    expect(viewer.of('guest-you').at(-1)).toMatchObject({ state: 'asking' });
    expect(host.of('guest-asks').at(-1)).toMatchObject({ asks: [{ nickname: 'vic' }] });
    t.say(host, { type: 'guest-off', id: '22222222-2222-4222-8222-222222222222' });
    await flush();
    expect(t.guests.endTurnById).toHaveBeenCalledWith(
      STREAM,
      '22222222-2222-4222-8222-222222222222',
      'off',
    );
  });

  it('a person with a block with a guest reads neither the guest in the list nor the line; others do', async () => {
    const t = setup();
    blocked(t, 'blk', ['g1']);
    await hostOf(t, 3);
    const blk = await personOf(t, 'blk', 3);
    const fine = await personOf(t, 'fine', 3);
    t.stageState.guests = [guestRow('g1')];
    t.stageState.emit({ kind: 'changed', streamId: STREAM });
    t.stageState.emit({ kind: 'went-on', streamId: STREAM, userId: 'g1', nickname: 'g1' });
    await flush();
    expect((blk.of('guests').at(-1) as { on: unknown[] }).on).toEqual([]);
    expect(blk.of('joined').filter((m) => 'stage' in m)).toEqual([]);
    expect((fine.of('guests').at(-1) as { on: unknown[] }).on).toHaveLength(1);
    expect(fine.of('joined').filter((m) => 'stage' in m)).toHaveLength(1);
  });

  it('somebody with a block with a guest on camera cannot join the room even with a ticket made before', async () => {
    const t = setup();
    blocked(t, 'blk', ['g1']);
    t.stageState.guests = [guestRow('g1')];
    await hostOf(t, 3);
    const blk = await personOf(t, 'blk', 3);
    expect(blk.of('ready')).toEqual([]);
    expect(blk.closedWith).toBe(4003);
    expect(blk.of('ended')).toContainEqual(expect.objectContaining({ reason: 'blocked' }));
  });

  it('a kick of a guest closes their socket, tells the host, and drops what they asked for', async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    const guest = await personOf(t, 'g1', 3);
    t.say(guest, { type: 'guest-ask' });
    await flush();
    const viewerId = (host.of('viewer-joined')[0] as { viewerId: string }).viewerId;
    t.say(host, { type: 'kick', viewerId });
    await flush();
    expect(t.live.kickFromSfu).toHaveBeenCalledWith(STREAM, 'g1');
    expect(guest.closedWith).not.toBeNull();
    expect(guest.of('kicked')).toHaveLength(1);
    expect(host.of('guest-asks').at(-1)).toMatchObject({ asks: [] });
  });

  it('a block of a guest (the stage says "remove") closes their sockets and tells the host', async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    const guest = await personOf(t, 'g1', 3);
    const viewerId = (host.of('viewer-joined')[0] as { viewerId: string }).viewerId;
    t.stageState.emit({ kind: 'remove', streamId: STREAM, userId: 'g1', reason: 'blocked' });
    await flush();
    expect(guest.of('ended')).toContainEqual(expect.objectContaining({ reason: 'blocked' }));
    expect(guest.closedWith).toBe(4003);
    expect(host.of('viewer-left')).toContainEqual(expect.objectContaining({ viewerId }));
  });

  it('the blocks of a new guest are read with one query per guest, not one per viewer', async () => {
    const t = setup();
    await hostOf(t, 3);
    for (const id of ['a', 'b', 'c', 'd']) await personOf(t, id, 3);
    t.live.blockedAmong.mockClear();
    t.stageState.guests = [guestRow('a')];
    t.stageState.emit({ kind: 'changed', streamId: STREAM });
    await flush();
    const asked = t.live.blockedAmong.mock.calls.filter(([id]) => id === 'a');
    expect(asked).toHaveLength(1);
    expect(t.live.blockedAmong).toHaveBeenCalledTimes(1);
  });

  it('a guest who goes to watch another Live has the turn here ended at once', async () => {
    const t = setup();
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await hostOf(t, 3);
    await t.connect(
      {
        userId: 'host-b',
        hostId: 'host-b',
        role: 'host',
        nickname: 'b',
        streamId: OTHER,
        sfu: true,
      },
      3,
    );
    await personOf(t, 'g1', 3);
    await t.connect(
      {
        userId: 'g1',
        hostId: 'host-b',
        role: 'viewer',
        nickname: 'g1',
        streamId: OTHER,
        sfu: true,
      },
      3,
    );
    expect(t.guests.endTurn).toHaveBeenCalledWith(STREAM, 'g1', 'left');
  });

  it("the host reads a guest's socket go and come back in the list", async () => {
    const t = setup();
    const host = await hostOf(t, 3);
    t.stageState.guests = [guestRow('g1')];
    const chat = await personOf(t, 'g1', 3);
    await flush();
    const lastIds = () =>
      (host.of('guests').at(-1)!.on as { viewerId: string | null }[])[0]!.viewerId;
    expect(lastIds()).toEqual(expect.any(String));
    chat.close();
    await flush();
    expect(lastIds()).toBeNull();
    await personOf(t, 'g1', 3);
    await flush();
    expect(lastIds()).toEqual(expect.any(String));
  });
});

/** A lookup the test settles by hand, in the order it likes. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const texts = (socket: FakeSocket) => socket.of('comment').map((message) => message.text);
/** Hides what contains "secret", as the database would for a word of the host. */
const hidesSecret = (t: ReturnType<typeof setup>) => {
  t.hiddenWords.hasAny.mockResolvedValue(true);
  t.hiddenWords.matches.mockImplementation(async (_host, text) => text.includes('secret'));
};

describe('SwipeLiveGateway: hidden words', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads whether the host has words once, and asks nothing for a host with none', async () => {
    const t = setup();
    const host = await t.host();
    const a = await t.viewer('a');
    await t.viewer('b');
    t.say(a, { type: 'comment', text: 'secret one' });
    t.say(a, { type: 'comment', text: 'two' });
    await flush();
    expect(texts(host)).toEqual(['secret one', 'two']);
    expect(t.hiddenWords.hasAny).toHaveBeenCalledTimes(1);
    expect(t.hiddenWords.hasAny).toHaveBeenCalledWith(HOST);
    expect(t.hiddenWords.matches).not.toHaveBeenCalled();
  });

  it('a comment with a hidden word reaches only its author, is not kept and cannot be pinned', async () => {
    const t = setup();
    hidesSecret(t);
    const host = await t.host(2);
    const a = await t.viewer('a');
    const b = await t.viewer('b', STREAM, 3);
    t.say(a, { type: 'comment', text: 'a secret here' });
    t.say(a, { type: 'comment', text: 'a fine one' });
    await flush();
    expect(texts(a)).toEqual(['a secret here', 'a fine one']);
    expect(texts(host)).toEqual(['a fine one']);
    expect(texts(b)).toEqual(['a fine one']);
    expect(
      t
        .hooks()
        .transcriptOf(STREAM)
        .map((line) => line.text),
    ).toEqual(['a fine one']);

    // The author's page has the id it was sent: the host cannot pin it all the same.
    const hiddenId = a.of('comment')[0]!.id as string;
    t.say(host, { type: 'pin', commentId: hiddenId });
    await flush();
    expect(host.of('error').map((error) => error.code)).toContain('COMMENT_GONE');
    expect(host.of('pinned')).toEqual([]);
  });

  it('works the same for every protocol version and for the mesh', async () => {
    const t = setup();
    hidesSecret(t);
    const host = await t.host();
    const old = await t.viewer('old');
    const v2 = await t.viewer('v2', STREAM, 2);
    const v3 = await t.viewer('v3', STREAM, 3);
    for (const person of [old, v2, v3]) t.say(person, { type: 'comment', text: 'secret' });
    await flush();
    expect(texts(host)).toEqual([]);
    for (const person of [old, v2, v3]) expect(texts(person)).toEqual(['secret']);
  });

  it("the host's own comments are never filtered, and cost no query", async () => {
    const t = setup();
    hidesSecret(t);
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(host, { type: 'comment', text: 'my own secret' });
    await flush();
    expect(texts(a)).toEqual(['my own secret']);
    expect(t.hiddenWords.matches).not.toHaveBeenCalled();
  });

  it("keeps the order of one author's comments whichever lookup answers first", async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const slow = deferred<boolean>();
    t.hiddenWords.matches.mockImplementation((_host, text) =>
      text === 'first' ? slow.promise : Promise.resolve(false),
    );
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(a, { type: 'comment', text: 'first' });
    t.say(a, { type: 'comment', text: 'second' });
    await flush();
    expect(texts(host)).toEqual([]);
    slow.resolve(false);
    await flush();
    expect(texts(host)).toEqual(['first', 'second']);
  });

  it('a comment sent while an earlier one waits waits too, even if the flag is lowered by then', async () => {
    const t = setup();
    const gate = deferred<boolean>();
    const read = deferred<boolean>();
    t.hiddenWords.hasAny.mockImplementation(() => read.promise);
    t.hiddenWords.matches.mockImplementation((_host, text) =>
      text === 'one' ? gate.promise : Promise.resolve(false),
    );
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(a, { type: 'comment', text: 'one' });
    await flush();
    // The read says "no words" while the first comment still waits: the second does not overtake it.
    read.resolve(false);
    await flush();
    t.say(a, { type: 'comment', text: 'two' });
    await flush();
    expect(texts(host)).toEqual([]);
    gate.resolve(false);
    await flush();
    expect(texts(host)).toEqual(['one', 'two']);
    expect(
      (
        t.gateway as unknown as { rooms: Map<string, { checking: Map<string, unknown> }> }
      ).rooms.get(STREAM)!.checking.size,
    ).toBe(0);
  });

  it('a first word added while the flag is being read keeps the room looking', async () => {
    const t = setup();
    const read = deferred<boolean>();
    t.hiddenWords.hasAny.mockImplementation(() => read.promise);
    t.hiddenWords.matches.mockImplementation(async (_host, text) => text.includes('secret'));
    const host = await t.host();
    const a = await t.viewer('a');
    // Until it is read, the host counts as having words: the comment is looked up.
    t.say(a, { type: 'comment', text: 'secret early' });
    await flush();
    expect(t.hiddenWords.matches).toHaveBeenCalledTimes(1);
    t.hiddenState.added(HOST);
    read.resolve(false);
    await flush();
    t.say(a, { type: 'comment', text: 'secret later' });
    await flush();
    expect(t.hiddenWords.matches).toHaveBeenCalledTimes(2);
    expect(texts(host)).toEqual([]);
  });

  it('a host with no words starts to be filtered from the next comment after adding the first', async () => {
    const t = setup();
    t.hiddenWords.matches.mockImplementation(async (_host, text) => text.includes('secret'));
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(a, { type: 'comment', text: 'secret before' });
    await flush();
    expect(texts(host)).toEqual(['secret before']);
    t.hiddenState.added('somebody-else');
    t.say(a, { type: 'comment', text: 'secret still' });
    await flush();
    expect(texts(host)).toEqual(['secret before', 'secret still']);
    t.hiddenState.added(HOST);
    t.say(a, { type: 'comment', text: 'secret after' });
    await flush();
    expect(texts(host)).toEqual(['secret before', 'secret still']);
    expect(texts(a)).toContain('secret after');
  });

  it('a failed read of the flag counts as true, and logs the kind of fault, never a text', async () => {
    const t = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    t.hiddenWords.hasAny.mockRejectedValue(new Error('select where key in (secret-word)'));
    t.hiddenWords.matches.mockResolvedValue(false);
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(a, { type: 'comment', text: 'hello' });
    await flush();
    expect(t.hiddenWords.matches).toHaveBeenCalledTimes(1);
    expect(texts(host)).toEqual(['hello']);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-word');
  });

  it('if the words cannot be read the comment reaches only its author, and the fault has no text', async () => {
    const t = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const failure = Object.assign(new Error('Invalid findFirst: key in ["private phrase"]'), {
      code: 'P1001',
    });
    t.hiddenWords.matches.mockRejectedValue(failure);
    const host = await t.host();
    const a = await t.viewer('a');
    const b = await t.viewer('b');
    t.say(a, { type: 'comment', text: 'private phrase' });
    await flush();
    expect(texts(a)).toEqual(['private phrase']);
    expect(texts(host)).toEqual([]);
    expect(texts(b)).toEqual([]);
    expect(t.hooks().transcriptOf(STREAM)).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).toContain('Error P1001');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private phrase');
  });

  it('drops a comment whose author was kicked during the wait', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const gate = deferred<boolean>();
    t.hiddenWords.matches.mockImplementation(() => gate.promise);
    const host = await t.host();
    const a = await t.viewer('a');
    const joined = host.of('viewer-joined')[0]!.viewerId as string;
    t.say(a, { type: 'comment', text: 'hello' });
    await flush();
    t.say(host, { type: 'kick', viewerId: joined });
    gate.resolve(false);
    await flush();
    expect(texts(host)).toEqual([]);
    expect(texts(a)).toEqual([]);
    expect(t.hooks().transcriptOf(STREAM)).toEqual([]);
  });

  it('drops the comment of an author who blocked the host during the wait, and reads blocks at delivery', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const gate = deferred<boolean>();
    t.hiddenWords.matches.mockImplementation(() => gate.promise);
    const host = await t.host();
    const a = await t.viewer('a');
    const b = await t.viewer('b');
    const c = await t.viewer('c');
    t.say(a, { type: 'comment', text: 'one' });
    t.say(c, { type: 'comment', text: 'two' });
    await flush();
    // a blocks b while the lookups run: b never receives it. c blocks the host: c is out.
    t.hooks().handleBlock('a', 'b');
    t.hooks().handleBlock('c', HOST);
    gate.resolve(false);
    await flush();
    expect(texts(b)).toEqual([]);
    expect(texts(host)).toEqual(['one']);
    expect(texts(a)).toEqual(['one']);
    expect(texts(c)).toEqual([]);
    expect(
      t
        .hooks()
        .transcriptOf(STREAM)
        .map((line) => line.text),
    ).toEqual(['one']);
  });

  it('a comments switch turned off during the wait refuses the comment to its author alone', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const gate = deferred<boolean>();
    t.hiddenWords.matches.mockImplementation(() => gate.promise);
    const host = await t.host(2);
    const a = await t.viewer('a', STREAM, 2);
    t.say(a, { type: 'comment', text: 'hello' });
    await flush();
    t.say(host, { type: 'comments', on: false });
    gate.resolve(false);
    await flush();
    expect(texts(host)).toEqual([]);
    expect(texts(a)).toEqual([]);
    expect(a.of('error').map((error) => error.code)).toEqual(['COMMENTS_OFF']);
    expect(t.hooks().transcriptOf(STREAM)).toEqual([]);
  });

  it('a Live that ends during the wait delivers nothing and leaves no room behind', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const gate = deferred<boolean>();
    t.hiddenWords.matches.mockImplementation(() => gate.promise);
    const host = await t.host();
    const a = await t.viewer('a');
    t.say(a, { type: 'comment', text: 'hello' });
    await flush();
    const rooms = (t.gateway as unknown as { rooms: Map<string, { transcript: unknown[] }> }).rooms;
    const room = rooms.get(STREAM)!;
    const closed = t.hooks().forceEnd(STREAM, 'ended');
    expect(closed?.transcript).toEqual([]);
    gate.resolve(false);
    await flush();
    // The room that ended keeps nothing the late check could have added.
    expect(room.transcript).toEqual([]);
    expect(texts(host)).toEqual([]);
    expect(texts(a)).toEqual([]);
    expect((t.gateway as unknown as { rooms: Map<string, unknown> }).rooms.size).toBe(0);
  });
});
