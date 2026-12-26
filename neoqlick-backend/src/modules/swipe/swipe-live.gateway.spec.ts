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
import { SwipeLiveRoomService } from './swipe-live-room.service.js';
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
    writeCounts: vi.fn<(streamId: string, counts: unknown) => Promise<void>>(async () => undefined),
    blockViewerFromLive: vi.fn(async () => undefined),
    kickFromSfu: vi.fn(async () => undefined),
    commentsOn: vi.fn<(streamId: string) => Promise<boolean | null>>(async () => true),
    isPractice: vi.fn<(streamId: string) => Promise<boolean>>(async () => false),
    recordingOf: vi.fn(
      async (_streamId: string) => null as { record: boolean; recording: boolean } | null,
    ),
    storeCommentsOn: vi.fn(async () => undefined),
    moderatorsOf: vi.fn<(streamId: string, sfu: boolean) => Promise<string[]>>(async () => []),
    nameModerator: vi.fn<(streamId: string, userId: string) => Promise<boolean>>(async () => true),
    unnameModerator: vi.fn(async () => undefined),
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
  const stage = new SwipeLiveStageService(guests as unknown as SwipeLiveGuestService);
  const gateway = new SwipeLiveGateway(
    { httpAdapter: undefined } as unknown as HttpAdapterHost,
    { swipeOrigins: [], isProduction: false } as unknown as AppConfigService,
    live as unknown as SwipeLiveService,
    stage,
    hiddenWords as unknown as SwipeLiveHiddenWordsService,
    new SwipeLiveRoomService(
      live as unknown as SwipeLiveService,
      hiddenWords as unknown as SwipeLiveHiddenWordsService,
      stage,
    ),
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
      // The window closed; the summary's write waits for its own 30 seconds.
      const waiting = vi.getTimerCount();
      expect(waiting).toBe(idle + 1);
      await vi.advanceTimersByTimeAsync(30_000);
      // The write fired and left no timer; the others that were open then have gone too.
      expect(vi.getTimerCount()).toBeLessThan(waiting);
      const open = vi.getTimerCount();
      t.say(a, { type: 'hearts', n: 1 });
      t.hooks().forceEnd(STREAM, 'ended');
      expect(vi.getTimerCount()).toBe(open);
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

type Setup = ReturnType<typeof setup>;
const host4 = (t: Setup, v = 4) =>
  t.connect({ userId: HOST, hostId: HOST, role: 'host', nickname: 'host', sfu: true }, v);
const viewer4 = (t: Setup, userId: string, v = 4) =>
  t.connect({ userId, hostId: HOST, role: 'viewer', nickname: userId, sfu: true }, v);
const selfId = (socket: FakeSocket): string => String(socket.of('ready')[0]?.selfId);
const errors = (socket: FakeSocket): unknown[] => socket.of('error').map((m) => m.code);
const lastQuestions = (socket: FakeSocket) =>
  socket.of('questions').at(-1) as { items: { id: string; text: string }[]; more: number };
const shownOf = (socket: FakeSocket) =>
  socket.of('question-shown').map((m) => m.question as { id: string } | null);
const onCamera = (t: Setup, userId: string): void => {
  t.stageState.guests = [
    { id: 'turn-1', userId, slot: 0, startedAt: new Date(), nickname: userId, verified: false },
  ];
};
const ask = async (socket: FakeSocket, text: string): Promise<void> => {
  say(socket, { type: 'question', text });
  await flush();
};
const questionId = (host: FakeSocket, text: string): string =>
  lastQuestions(host).items.find((item) => item.text === text)?.id ?? 'missing';
const NOBODY = '11111111-1111-4111-8111-111111111112';

const name = async (host: FakeSocket, viewer: FakeSocket, on = true): Promise<void> => {
  say(host, { type: 'moderator', viewerId: selfId(viewer), on });
  await flush();
};

async function modRoom(t: Setup) {
  t.live.moderatorsOf.mockResolvedValue(['mod']);
  const host = await host4(t);
  const mod = await viewer4(t, 'mod');
  const a = await viewer4(t, 'a');
  return { host, mod, a };
}

const namesOf = (message: Record<string, unknown> | undefined): unknown[] =>
  ((message?.list ?? []) as { nickname: string }[]).map((row) => row.nickname);

describe('SwipeLiveGateway: protocol 4 (questions and moderators)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('P1 a page of protocol 4 is answered with v 4 and the room of this delivery; a newer page is answered with the newest', async () => {
    const t = setup();
    const host = await host4(t);
    const viewer = await viewer4(t, 'a');
    const newer = await viewer4(t, 'b', 6);
    expect(host.of('ready')[0]).toMatchObject({
      v: 4,
      asking: true,
      questions: { items: [], more: 0 },
    });
    expect(viewer.of('ready')[0]).toMatchObject({
      v: 4,
      asking: true,
      shown: null,
      moderator: false,
    });
    expect(newer.of('ready')[0]).toMatchObject({ v: 5 });
  });

  it('P2 a mixed room of version 1 to 4: nothing new reaches a socket of 1, 2 or 3', async () => {
    const t = setup();
    const host = await host4(t);
    const v1 = await t.viewer('v1', STREAM, 1);
    const v2 = await t.viewer('v2', STREAM, 2);
    const v3 = await t.viewer('v3', STREAM, 3);
    const v4 = await viewer4(t, 'v4');
    await ask(v4, 'Hello there');
    say(host, { type: 'question-show', id: questionId(host, 'Hello there') });
    await name(host, v4);
    await name(host, v4, false);
    const newTypes = ['asking', 'question-shown', 'questions', 'moderator', 'moderator-you'];
    for (const socket of [v1, v2, v3]) {
      expect(socket.sent.filter((m) => newTypes.includes(String(m.type)))).toEqual([]);
      for (const key of ['asking', 'shown', 'moderator', 'questions']) {
        expect(socket.of('ready')[0]).not.toHaveProperty(key);
      }
    }
    expect(v3.of('ready')[0]).toMatchObject({ v: 3 });
    expect(v2.of('ready')[0]).toMatchObject({ v: 2 });
    expect(v1.of('ready')[0]).not.toHaveProperty('v');
  });

  it('P3 a socket below 4 that sends a message of protocol 4 is ignored and told nothing', async () => {
    const t = setup();
    await host4(t);
    const v3 = await t.viewer('v3', STREAM, 3);
    say(v3, { type: 'question', text: 'Hello there' });
    say(v3, { type: 'moderator', viewerId: NOBODY, on: true });
    say(v3, { type: 'question-show', id: NOBODY });
    await flush();
    expect(v3.of('error')).toEqual([]);
  });

  it('Q1 a question reaches the host only, in its list; the author and the others read nothing', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const b = await viewer4(t, 'b');
    const before = [a.sent.length, b.sent.length];
    await ask(a, 'What is your name');
    expect(lastQuestions(host).more).toBe(0);
    expect(lastQuestions(host).items).toEqual([
      expect.objectContaining({ nickname: 'a', text: 'What is your name', verified: false }),
    ]);
    expect(Object.keys(lastQuestions(host).items[0] ?? {}).toSorted()).toEqual([
      'at',
      'id',
      'nickname',
      'text',
      'verified',
    ]);
    expect(a.sent.length).toBe(before[0]);
    expect(b.sent.length).toBe(before[1]);
  });

  it('Q2 a question from the host or from a guest is ignored', async () => {
    const t = setup();
    const host = await host4(t);
    const g = await viewer4(t, 'g');
    onCamera(t, 'g');
    await ask(host, 'From the host');
    await ask(g, 'From a guest');
    expect(host.of('questions')).toEqual([]);
    expect(errors(g)).toEqual([]);
    expect(errors(host)).toEqual([]);
  });

  it('Q3 a host whose page is below 4 means no question: UNAVAILABLE, and asking is false', async () => {
    const t = setup();
    const host = await host4(t, 3);
    const a = await viewer4(t, 'a');
    expect(a.of('ready')[0]).toMatchObject({ asking: false });
    await ask(a, 'Anybody there');
    expect(errors(a)).toEqual(['UNAVAILABLE']);
    expect(host.of('questions')).toEqual([]);
  });

  it('Q4 asking turns true for every page of protocol 4 when the host comes on a page of 4', async () => {
    const t = setup();
    const old = await host4(t, 3);
    const a = await viewer4(t, 'a');
    const v3 = await t.viewer('v3', STREAM, 3);
    old.close();
    await host4(t);
    expect(a.of('asking')).toEqual([{ type: 'asking', on: true }]);
    expect(v3.of('asking')).toEqual([]);
  });

  it('Q5 a host who comes back on an older page: asking false and the shown question ends', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await ask(a, 'Show me');
    say(host, { type: 'question-show', id: questionId(host, 'Show me') });
    await flush();
    expect(shownOf(a)).toEqual([expect.objectContaining({ id: expect.any(String) })]);
    host.close();
    await host4(t, 3);
    expect(a.of('asking').at(-1)).toEqual({ type: 'asking', on: false });
    expect(shownOf(a).at(-1)).toBeNull();
  });

  it('Q6 asking stays true while the host reconnects: questions wait in memory', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    host.close();
    await ask(a, 'Still there');
    expect(errors(a)).toEqual([]);
    const back = await host4(t);
    expect(back.of('ready')[0]).toMatchObject({
      questions: { items: [expect.objectContaining({ text: 'Still there' })], more: 0 },
    });
  });

  it('Q7 comments off refuses a question with COMMENTS_OFF', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    say(host, { type: 'comments', on: false });
    await ask(a, 'Too late');
    expect(errors(a)).toEqual(['COMMENTS_OFF']);
    expect(host.of('questions')).toEqual([]);
  });

  it('Q8 the contact guard, and one brake of 5 in 10 seconds shared by comments and questions', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await ask(a, 'Call me on whatsapp');
    say(a, { type: 'comment', text: 'one' });
    say(a, { type: 'comment', text: 'two' });
    say(a, { type: 'question', text: 'three here' });
    say(a, { type: 'question', text: 'four here' });
    say(a, { type: 'comment', text: 'five' });
    say(a, { type: 'question', text: 'six here' });
    await flush();
    expect(errors(a)).toEqual(['CONTACT_BLOCKED', 'RATE_LIMIT', 'RATE_LIMIT']);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['three here', 'four here']);
    await vi.advanceTimersByTimeAsync(10_001);
    await ask(a, 'later one');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(errors(a)).toEqual(['CONTACT_BLOCKED', 'RATE_LIMIT', 'RATE_LIMIT']);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual([
      'three here',
      'four here',
      'later one',
    ]);
  });

  it('Q9 a hidden word: nothing for the host and the author is told nothing; a failed read is the same', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    t.hiddenWords.matches.mockImplementation(async (_host, text) => {
      if (text.includes('broken')) throw new Error('database down: secret text');
      return text.includes('secret');
    });
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const warned = vi.spyOn(Logger.prototype, 'warn');
    const before = a.sent.length;
    await ask(a, 'A secret question');
    await ask(a, 'A broken one');
    await ask(a, 'A fine one');
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['A fine one']);
    expect(a.sent.length).toBe(before);
    expect(JSON.stringify(warned.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(warned.mock.calls)).not.toContain('broken');
  });

  it('Q10 one author keeps their order across a comment and a question that wait for the lookup', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const wait = deferred<boolean>();
    t.hiddenWords.matches.mockImplementationOnce(() => wait.promise);
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    say(a, { type: 'comment', text: 'first comment' });
    say(a, { type: 'question', text: 'then a question' });
    await flush();
    expect(texts(host)).toEqual([]);
    expect(host.of('questions')).toEqual([]);
    wait.resolve(false);
    await flush();
    expect(texts(host)).toEqual(['first comment']);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['then a question']);
    const order = host.sent.map((m) => m.type).filter((x) => x === 'comment' || x === 'questions');
    expect(order).toEqual(['comment', 'questions']);
  });

  it('Q11 after the wait: removed, gone, comments off or on camera now, the question is not kept', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    const releases: ((hidden: boolean) => void)[] = [];
    t.hiddenWords.matches.mockImplementation(
      () => new Promise<boolean>((resolve) => releases.push(resolve)),
    );
    const host = await host4(t);
    const removed = await viewer4(t, 'removed');
    const gone = await viewer4(t, 'gone');
    const late = await viewer4(t, 'late');
    const guest = await viewer4(t, 'guest');
    for (const [socket, text] of [
      [removed, 'Removed one'],
      [gone, 'Gone one'],
      [late, 'Late one'],
      [guest, 'Guest one'],
    ] as const) {
      say(socket, { type: 'question', text });
    }
    await flush();
    say(host, { type: 'kick', viewerId: selfId(removed) });
    gone.close();
    onCamera(t, 'guest');
    say(host, { type: 'comments', on: false });
    for (const release of releases) release(false);
    await flush();
    expect(host.of('questions')).toEqual([]);
    expect(errors(late)).toEqual(['COMMENTS_OFF']);
    expect(errors(guest)).toEqual([]);
    expect(errors(removed)).toEqual([]);
  });

  it('Q12 the host shows a question to every page of protocol 4; the line has no id of the author', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const b = await viewer4(t, 'b');
    const v3 = await t.viewer('v3', STREAM, 3);
    await ask(a, 'On screen');
    const id = questionId(host, 'On screen');
    say(host, { type: 'question-show', id });
    await flush();
    for (const socket of [host, a, b]) {
      expect(socket.of('question-shown')).toEqual([
        {
          type: 'question-shown',
          question: {
            id,
            from: { nickname: 'a', verified: false },
            text: 'On screen',
            at: expect.any(String),
          },
        },
      ]);
    }
    expect(v3.of('question-shown')).toEqual([]);
    // Still open in the list, and one more line of the transcript kept for reports.
    expect(lastQuestions(host).items.map((q) => q.id)).toEqual([id]);
    expect(t.hooks().transcriptOf(STREAM)).toEqual([
      expect.objectContaining({ id, from: 'a', text: 'On screen', question: true }),
    ]);
  });

  it('Q13 a block with the author makes the shown question null, also when the block comes later', async () => {
    const t = setup();
    blocked(t, 'b', ['a']);
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const b = await viewer4(t, 'b');
    const c = await viewer4(t, 'c');
    await ask(a, 'Blocked pair');
    say(host, { type: 'question-show', id: questionId(host, 'Blocked pair') });
    await flush();
    expect(shownOf(b)).toEqual([null]);
    expect(shownOf(c)).toEqual([expect.objectContaining({ text: 'Blocked pair' })]);
    t.hooks().handleBlock('a', 'c');
    await flush();
    expect(shownOf(c).at(-1)).toBeNull();
    // A newcomer who has a block with the author reads null in ready.
    blocked(t, 'd', ['a']);
    const d = await viewer4(t, 'd');
    expect(d.of('ready')[0]).toMatchObject({ shown: null });
    const e = await viewer4(t, 'e');
    expect(e.of('ready')[0]).toMatchObject({
      shown: expect.objectContaining({ text: 'Blocked pair' }),
    });
  });

  it('Q14 showing another replaces it and the first stays open; done ends the line and the list entry', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await ask(a, 'First one');
    await ask(a, 'Second one');
    await vi.advanceTimersByTimeAsync(1_100);
    const first = questionId(host, 'First one');
    const second = questionId(host, 'Second one');
    say(host, { type: 'question-show', id: first });
    say(host, { type: 'question-show', id: second });
    await flush();
    expect(shownOf(a).map((q) => q?.id)).toEqual([first, second]);
    say(host, { type: 'question-done', id: second });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(shownOf(a).at(-1)).toBeNull();
    expect(lastQuestions(host).items.map((q) => q.id)).toEqual([first]);
  });

  it('Q14 one shown again and again is kept once for the reports: it pushes no comment out', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await ask(a, 'First one');
    await vi.advanceTimersByTimeAsync(1_100);
    const id = questionId(host, 'First one');
    for (let i = 0; i < 3; i += 1) say(host, { type: 'question-show', id });
    await flush();
    expect(shownOf(a)).toHaveLength(3);
    expect(t.hooks().transcriptOf(STREAM)).toEqual([
      expect.objectContaining({ id, text: 'First one', question: true }),
    ]);
  });

  it('Q15 an id that is not open is QUESTION_GONE, for show and for done', async () => {
    const t = setup();
    const host = await host4(t);
    say(host, { type: 'question-show', id: NOBODY });
    say(host, { type: 'question-done', id: NOBODY });
    await flush();
    expect(errors(host)).toEqual(['QUESTION_GONE', 'QUESTION_GONE']);
  });

  it('Q16 a shown question is not a comment: it cannot be pinned, nor can its author be removed by it', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await ask(a, 'Not a comment');
    const id = questionId(host, 'Not a comment');
    say(host, { type: 'question-show', id });
    say(host, { type: 'pin', commentId: id });
    say(host, { type: 'kick', commentId: id });
    await flush();
    expect(errors(host)).toEqual(['COMMENT_GONE', 'COMMENT_GONE']);
    expect(a.closedWith).toBeNull();
    expect(t.hooks().commentAuthorOf(STREAM, id)).toBeNull();
  });

  it('Q17 an author who is removed loses their questions and the line; one who leaves keeps them', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const b = await viewer4(t, 'b');
    const c = await viewer4(t, 'c');
    await ask(a, 'From a');
    await ask(b, 'From b');
    await ask(c, 'From c');
    say(host, { type: 'question-show', id: questionId(host, 'From a') });
    await flush();
    b.close();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['From a', 'From b', 'From c']);
    say(host, { type: 'kick', viewerId: selfId(a) });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['From b', 'From c']);
    expect(shownOf(c).at(-1)).toBeNull();
  });

  it('Q18 an author blocked by the host, or out of standing, loses theirs', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const b = await viewer4(t, 'b');
    await ask(a, 'From a');
    await ask(b, 'From b');
    t.hooks().handleBlock(HOST, 'a');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['From b']);
    t.hooks().dropViewers(new Set(['b']), 'standing');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(lastQuestions(host).items).toEqual([]);
  });

  it('Q19 the list is the oldest 20 with the count of the others, and goes out once a second', async () => {
    const t = setup();
    const host = await host4(t);
    const viewers: FakeSocket[] = [];
    for (let i = 0; i < 6; i += 1) viewers.push(await viewer4(t, `v${String(i)}`));
    for (let round = 0; round < 5; round += 1) {
      for (const [i, socket] of viewers.entries()) {
        say(socket, { type: 'question', text: `Round ${String(round)} from ${String(i)}` });
      }
      await vi.advanceTimersByTimeAsync(10_001);
    }
    await vi.advanceTimersByTimeAsync(1_100);
    const last = lastQuestions(host);
    expect(last.items).toHaveLength(20);
    expect(last.more).toBe(10);
    expect(last.items[0]?.text).toBe('Round 0 from 0');
    expect(host.of('questions').length).toBeLessThan(30);
  });

  it('Q20 an idle room has no timer for questions: one is set on a change and it ends', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await vi.advanceTimersByTimeAsync(2_000);
    const idle = vi.getTimerCount();
    await ask(a, 'One');
    await ask(a, 'Two');
    expect(vi.getTimerCount()).toBeGreaterThan(idle);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(vi.getTimerCount()).toBe(idle);
    expect(lastQuestions(host).items).toHaveLength(2);
  });

  it('Q21 the room that ends takes its question timer with it', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await vi.advanceTimersByTimeAsync(2_000);
    const idle = vi.getTimerCount();
    await ask(a, 'One');
    await ask(a, 'Two');
    t.hooks().forceEnd(STREAM, 'ended');
    await flush();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(idle);
    expect(host.closedWith).toBe(1000);
  });

  // ---- Moderators ----------------------------------------------------------------------------------

  it('M1 naming: written once, the person is told, the host sees the row, nobody else', async () => {
    const t = setup();
    const host = await host4(t);
    const mod = await viewer4(t, 'mod');
    const other = await viewer4(t, 'other');
    await name(host, mod);
    expect(t.live.nameModerator).toHaveBeenCalledWith(STREAM, 'mod');
    expect(mod.of('moderator-you')).toEqual([{ type: 'moderator-you', on: true }]);
    expect(host.of('moderator')).toEqual([{ type: 'moderator', viewerId: selfId(mod), on: true }]);
    expect(other.of('moderator-you')).toEqual([]);
    expect(other.of('moderator')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_100);
    const rows = (host.of('viewers').at(-1)?.list ?? []) as Record<string, unknown>[];
    expect(rows.find((row) => row.nickname === 'mod')).toMatchObject({
      moderator: true,
      canMod: true,
    });
    expect(rows.find((row) => row.nickname === 'other')).toMatchObject({
      moderator: false,
      canMod: true,
    });
  });

  it('M2 a naming of a page below 4, of an absent person or of the host is VIEWER_GONE', async () => {
    const t = setup();
    const host = await host4(t);
    const old = await viewer4(t, 'old', 3);
    say(host, { type: 'moderator', viewerId: selfId(old), on: true });
    say(host, { type: 'moderator', viewerId: NOBODY, on: true });
    say(host, { type: 'moderator', viewerId: selfId(host), on: true });
    await flush();
    expect(errors(host)).toEqual(['VIEWER_GONE', 'VIEWER_GONE', 'VIEWER_GONE']);
    expect(t.live.nameModerator).not.toHaveBeenCalled();
  });

  it('M3 a failed naming, or a refused write, is UNAVAILABLE and nothing changes', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    t.live.nameModerator.mockRejectedValueOnce(new Error('down'));
    await name(host, a);
    t.live.nameModerator.mockResolvedValueOnce(false);
    await name(host, a);
    expect(errors(host)).toEqual(['UNAVAILABLE', 'UNAVAILABLE']);
    expect(a.of('moderator-you')).toEqual([]);
    expect(host.of('moderator')).toEqual([]);
    expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
  });

  it('M4 the person leaves during the write: the naming is undone and the host is told UNAVAILABLE', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const write = deferred<boolean>();
    t.live.nameModerator.mockImplementationOnce(() => write.promise);
    say(host, { type: 'moderator', viewerId: selfId(a), on: true });
    await flush();
    a.close();
    write.resolve(true);
    await flush();
    expect(t.live.unnameModerator).toHaveBeenCalledWith(STREAM, 'a');
    expect(errors(host)).toEqual(['UNAVAILABLE']);
    expect(host.of('moderator')).toEqual([]);
    expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
  });

  it('M5 the person is removed during the write: the removal wins and the row is cleared', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const write = deferred<boolean>();
    t.live.nameModerator.mockImplementationOnce(() => write.promise);
    say(host, { type: 'moderator', viewerId: selfId(a), on: true });
    await flush();
    say(host, { type: 'kick', viewerId: selfId(a) });
    write.resolve(true);
    await flush();
    expect(t.live.unnameModerator).toHaveBeenCalledWith(STREAM, 'a');
    expect(a.of('moderator-you')).toEqual([]);
    expect(host.of('moderator')).toEqual([]);
    expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
  });

  it('M6 a block with the host, or a lost standing, during the write: the same', async () => {
    for (const lose of [
      (t: Setup) => t.hooks().handleBlock(HOST, 'a'),
      (t: Setup) => t.hooks().dropViewers(new Set(['a']), 'standing'),
    ]) {
      const t = setup();
      const host = await host4(t);
      const a = await viewer4(t, 'a');
      const write = deferred<boolean>();
      t.live.nameModerator.mockImplementationOnce(() => write.promise);
      say(host, { type: 'moderator', viewerId: selfId(a), on: true });
      await flush();
      lose(t);
      write.resolve(true);
      await flush();
      expect(t.live.unnameModerator).toHaveBeenCalledWith(STREAM, 'a');
      expect(a.of('moderator-you')).toEqual([]);
      expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
    }
  });

  it('M7 an unnaming under a naming that is being written wins; the writes run in order', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    const write = deferred<boolean>();
    const calls: string[] = [];
    t.live.nameModerator.mockImplementationOnce(() => {
      calls.push('name');
      return write.promise;
    });
    t.live.unnameModerator.mockImplementation(async () => {
      calls.push('unname');
    });
    say(host, { type: 'moderator', viewerId: selfId(a), on: true });
    await flush();
    say(host, { type: 'moderator', viewerId: selfId(a), on: false });
    await flush();
    write.resolve(true);
    await flush();
    expect(calls).toEqual(['name', 'unname']);
    expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
    expect(a.of('moderator-you')).toEqual([]);
    expect(errors(host)).toEqual([]);
  });

  it('M8 an unnaming takes effect at once and never fails for the host; its write is retried', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await name(host, a);
    t.live.unnameModerator
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(undefined);
    await name(host, a, false);
    await vi.advanceTimersByTimeAsync(200);
    expect(a.of('moderator-you').at(-1)).toEqual({ type: 'moderator-you', on: false });
    expect(t.live.unnameModerator).toHaveBeenCalledTimes(3);
    expect(errors(host)).toEqual([]);
    expect(t.hooks().isModerator(STREAM, 'a')).toBe(false);
  });

  it('M9 the role is in the room: a return keeps it, and a room made again reads it from the rows', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await name(host, a);
    a.close();
    const back = await viewer4(t, 'a');
    expect(back.of('ready')[0]).toMatchObject({ moderator: true });
    // A second tab replaces the first.
    const again = await viewer4(t, 'a');
    expect(back.closedWith).toBe(4009);
    expect(again.of('ready')[0]).toMatchObject({ moderator: true });

    const fresh = setup();
    fresh.live.moderatorsOf.mockResolvedValue(['m']);
    await host4(fresh);
    const m = await viewer4(fresh, 'm');
    const plain = await viewer4(fresh, 'p');
    expect(fresh.live.moderatorsOf).toHaveBeenCalledWith(STREAM, true);
    expect(m.of('ready')[0]).toMatchObject({ moderator: true });
    expect(plain.of('ready')[0]).toMatchObject({ moderator: false });
    expect(fresh.live.moderatorsOf).toHaveBeenCalledTimes(1);
  });

  it('M10 a mesh Live asks for no moderators', async () => {
    const t = setup();
    await t.host(4);
    expect(t.live.moderatorsOf).toHaveBeenCalledWith(STREAM, false);
  });

  it('M11 a moderator on a page below 4 is a viewer: its removals and switches are ignored', async () => {
    const t = setup();
    t.live.moderatorsOf.mockResolvedValue(['m']);
    const host = await host4(t);
    const m = await viewer4(t, 'm', 3);
    const a = await viewer4(t, 'a');
    say(m, { type: 'kick', viewerId: selfId(a) });
    say(m, { type: 'comments', on: false });
    await flush();
    expect(a.closedWith).toBeNull();
    expect(m.of('error')).toEqual([]);
    expect(host.of('comments')).toEqual([]);
  });

  it('M12 a moderator removes a plain viewer, without the block, and the removal is stored', async () => {
    const t = setup();
    const { mod, a } = await modRoom(t);
    say(mod, { type: 'kick', viewerId: selfId(a) });
    await flush();
    expect(a.of('kicked')).toEqual([{ type: 'kicked' }]);
    expect(a.closedWith).toBe(4003);
    expect(t.live.kickFromSfu).toHaveBeenCalledWith(STREAM, 'a');
    expect(t.live.blockViewerFromLive).not.toHaveBeenCalled();
    expect(mod.of('error')).toEqual([]);
  });

  it('M13 the block flag of a moderator is FORBIDDEN and removes nobody', async () => {
    const t = setup();
    const { mod, a } = await modRoom(t);
    say(mod, { type: 'kick', viewerId: selfId(a), block: true });
    await flush();
    expect(errors(mod)).toEqual(['FORBIDDEN']);
    expect(a.closedWith).toBeNull();
    expect(t.live.blockViewerFromLive).not.toHaveBeenCalled();
  });

  it('M14 the host, a guest and another moderator are FORBIDDEN to a moderator', async () => {
    const t = setup();
    t.live.moderatorsOf.mockResolvedValue(['mod', 'mod2']);
    const host = await host4(t);
    const mod = await viewer4(t, 'mod');
    const mod2 = await viewer4(t, 'mod2');
    const g = await viewer4(t, 'g');
    onCamera(t, 'g');
    for (const target of [host, mod2, g]) say(mod, { type: 'kick', viewerId: selfId(target) });
    await flush();
    expect(errors(mod)).toEqual(['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN']);
    expect(mod2.closedWith).toBeNull();
    expect(g.closedWith).toBeNull();
    expect(t.live.kickFromSfu).not.toHaveBeenCalled();
  });

  it('M15 a person with a block with the moderator is VIEWER_GONE, the same as nobody', async () => {
    const t = setup();
    blocked(t, 'mod', ['a']);
    const { mod, a } = await modRoom(t);
    say(mod, { type: 'kick', viewerId: selfId(a) });
    say(mod, { type: 'kick', viewerId: NOBODY });
    await flush();
    expect(errors(mod)).toEqual(['VIEWER_GONE', 'VIEWER_GONE']);
    expect(a.closedWith).toBeNull();
  });

  it('M16 by commentId: the author is removed, one who left is stored, a block or nothing is COMMENT_GONE', async () => {
    const t = setup();
    blocked(t, 'mod', ['blocked']);
    t.live.moderatorsOf.mockResolvedValue(['mod']);
    const host = await host4(t);
    const mod = await viewer4(t, 'mod');
    const a = await viewer4(t, 'a');
    const left = await viewer4(t, 'left');
    const bl = await viewer4(t, 'blocked');
    for (const [socket, text] of [
      [a, 'from a'],
      [left, 'from left'],
      [bl, 'from blocked'],
      [host, 'from host'],
    ] as const) {
      say(socket, { type: 'comment', text });
    }
    await flush();
    const id = (text: string): string =>
      String(host.of('comment').find((m) => m.text === text)?.id ?? 'missing');
    left.close();
    say(mod, { type: 'kick', commentId: id('from a') });
    say(mod, { type: 'kick', commentId: id('from left') });
    say(mod, { type: 'kick', commentId: id('from blocked') });
    say(mod, { type: 'kick', commentId: id('from host') });
    say(mod, { type: 'kick', commentId: NOBODY });
    await flush();
    expect(a.closedWith).toBe(4003);
    expect(t.live.kickFromSfu).toHaveBeenCalledWith(STREAM, 'a');
    expect(t.live.kickFromSfu).toHaveBeenCalledWith(STREAM, 'left');
    expect(errors(mod)).toEqual(['COMMENT_GONE', 'FORBIDDEN', 'COMMENT_GONE']);
    expect(bl.closedWith).toBeNull();
    // The one who left cannot come back.
    const comeBack = await viewer4(t, 'left');
    expect(comeBack.of('error')).toEqual([{ type: 'error', code: 'KICKED' }]);
  });

  it('M17 a moderator on camera is FORBIDDEN to kick and to switch comments; back, they may', async () => {
    const t = setup();
    const { host, mod, a } = await modRoom(t);
    onCamera(t, 'mod');
    say(mod, { type: 'kick', viewerId: selfId(a) });
    say(mod, { type: 'comments', on: false });
    await flush();
    expect(errors(mod)).toEqual(['FORBIDDEN', 'FORBIDDEN']);
    expect(a.closedWith).toBeNull();
    expect(host.of('comments')).toEqual([]);
    t.stageState.guests = [];
    say(mod, { type: 'comments', on: false });
    await flush();
    expect(host.of('comments')).toEqual([{ type: 'comments', on: false }]);
  });

  it('M18 a moderator switches comments: stored with the host id, shown to every page of protocol 2', async () => {
    const t = setup();
    const { host, mod, a } = await modRoom(t);
    say(mod, { type: 'comments', on: false });
    await flush();
    expect(host.of('comments')).toEqual([{ type: 'comments', on: false }]);
    expect(a.of('comments')).toEqual([{ type: 'comments', on: false }]);
    expect(t.live.storeCommentsOn).toHaveBeenCalledWith(STREAM, HOST, false);
  });

  it('M19 a moderator gets FORBIDDEN for what only the host does; a plain viewer is ignored', async () => {
    const t = setup();
    const { mod, a } = await modRoom(t);
    for (const message of [
      { type: 'pin', commentId: NOBODY },
      { type: 'unpin' },
      { type: 'end' },
      { type: 'question-show', id: NOBODY },
      { type: 'question-done', id: NOBODY },
      { type: 'moderator', viewerId: selfId(a), on: true },
      { type: 'guest-invite', viewerId: selfId(a) },
      { type: 'guest-accept', viewerId: selfId(a) },
      { type: 'guest-decline', viewerId: selfId(a) },
      { type: 'guest-off', id: NOBODY },
    ]) {
      say(mod, message);
      say(a, message);
    }
    await flush();
    expect(errors(mod)).toEqual(Array.from({ length: 10 }, () => 'FORBIDDEN'));
    expect(errors(a)).toEqual([]);
    expect(t.live.endFromGateway).not.toHaveBeenCalled();
    expect(t.live.nameModerator).not.toHaveBeenCalled();
  });

  it('M20 a moderator asks and comments as anybody', async () => {
    const t = setup();
    const { host, mod } = await modRoom(t);
    say(mod, { type: 'question', text: 'From the moderator' });
    say(mod, { type: 'comment', text: 'A comment' });
    await flush();
    expect(lastQuestions(host).items.map((q) => q.text)).toEqual(['From the moderator']);
    expect(texts(host)).toEqual(['A comment']);
  });

  it('M21 the moderator reads the viewers without the people they have a block with, and their count', async () => {
    const t = setup();
    blocked(t, 'mod', ['hidden']);
    t.live.moderatorsOf.mockResolvedValue(['mod']);
    const host = await host4(t);
    const mod = await viewer4(t, 'mod');
    const hidden = await viewer4(t, 'hidden');
    const shown = await viewer4(t, 'shown');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(namesOf(mod.of('viewers').at(-1))).toEqual(['mod', 'shown']);
    expect(mod.of('viewers').at(-1)).toMatchObject({ count: 2 });
    expect(namesOf(host.of('viewers').at(-1))).toEqual(['mod', 'hidden', 'shown']);
    expect(shown.of('viewers').at(-1)).toMatchObject({ count: 3 });
    expect(JSON.stringify(mod.sent)).not.toContain(selfId(hidden));
    // Leaving: the host hears, the moderator does not hear of a person it has a block with.
    hidden.close();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(host.of('viewer-left')).toEqual([{ type: 'viewer-left', viewerId: selfId(hidden) }]);
    expect(mod.of('viewer-left')).toEqual([]);
    shown.close();
    expect(mod.of('viewer-left')).toEqual([{ type: 'viewer-left', viewerId: selfId(shown) }]);
  });

  it('M22 the moderator reads the list in ready with who is on camera; a plain viewer reads none', async () => {
    const t = setup();
    onCamera(t, 'a');
    t.live.moderatorsOf.mockResolvedValue(['mod']);
    await host4(t);
    const a = await viewer4(t, 'a');
    const mod = await viewer4(t, 'mod');
    const plain = await viewer4(t, 'plain');
    const ready = mod.of('ready')[0] as { viewers: Record<string, unknown>[] };
    expect(ready.viewers.find((row) => row.nickname === 'a')).toMatchObject({
      onCamera: true,
      moderator: false,
    });
    expect(ready.viewers.find((row) => row.nickname === 'mod')).toMatchObject({ moderator: true });
    expect(plain.of('ready')[0]).not.toHaveProperty('viewers');
    expect(a.of('ready')[0]).not.toHaveProperty('viewers');
  });

  it('M23 a moderator the host removes is no moderator, and a room that is gone has no answer', async () => {
    const t = setup();
    const { host, mod } = await modRoom(t);
    expect(t.hooks().isModerator(STREAM, 'mod')).toBe(true);
    say(host, { type: 'kick', viewerId: selfId(mod) });
    await flush();
    expect(t.hooks().isModerator(STREAM, 'mod')).toBe(false);
    expect(t.hooks().isModerator('no-room', 'mod')).toBeNull();
  });

  it('M24 a block between a viewer and a moderator is a block of two viewers: nobody is removed', async () => {
    const t = setup();
    const { host, mod, a } = await modRoom(t);
    t.hooks().handleBlock('mod', 'a');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(mod.closedWith).toBeNull();
    expect(a.closedWith).toBeNull();
    expect(t.hooks().isModerator(STREAM, 'mod')).toBe(true);
    const rows = (mod.of('viewers').at(-1)?.list ?? []) as { nickname: string }[];
    expect(rows.map((row) => row.nickname)).toEqual(['mod']);
    expect(host.of('viewers').at(-1)?.list).toHaveLength(2);
  });

  it('M26 a moderator who is unnamed, removed or gone while the stage is read is not obeyed', async () => {
    const lose = [
      async (_t: Setup, host: FakeSocket, mod: FakeSocket) => {
        say(host, { type: 'moderator', viewerId: selfId(mod), on: false });
        await flush();
      },
      async (_t: Setup, host: FakeSocket, mod: FakeSocket) => {
        say(host, { type: 'kick', viewerId: selfId(mod) });
        await flush();
      },
      async (_t: Setup, _host: FakeSocket, mod: FakeSocket) => {
        mod.close();
        await flush();
      },
    ];
    for (const change of lose) {
      for (const message of [{ type: 'kick' }, { type: 'comments', on: false }]) {
        const t = setup();
        const { host, mod, a } = await modRoom(t);
        const wait = deferred<OpenGuest[]>();
        t.guests.current.mockImplementationOnce(() => wait.promise);
        say(mod, { ...message, ...(message.type === 'kick' ? { viewerId: selfId(a) } : {}) });
        await flush();
        await change(t, host, mod);
        wait.resolve([]);
        await flush();
        expect(a.closedWith).toBeNull();
        expect(host.of('comments')).toEqual([]);
        expect(errors(mod)).toEqual([]);
      }
    }
  });

  it('M27 a naming that is being unwritten stops waiting when the room closes, tries once more, and leaves no timer', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await name(host, a);
    await vi.advanceTimersByTimeAsync(2_000);
    const idle = vi.getTimerCount();
    t.live.unnameModerator.mockRejectedValue(new Error('down'));
    await name(host, a, false);
    expect(t.live.unnameModerator).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBeGreaterThan(idle);
    t.hooks().forceEnd(STREAM, 'ended');
    await flush();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(idle);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.live.unnameModerator).toHaveBeenCalledTimes(2);
  });

  it('M27 a write that fails after the room closed waits for nothing: one last try and no timer', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    await name(host, a);
    await vi.advanceTimersByTimeAsync(2_000);
    const idle = vi.getTimerCount();
    const slow: { fail?: (error: Error) => void } = {};
    t.live.unnameModerator.mockReturnValueOnce(
      new Promise<undefined>((_, reject) => {
        slow.fail = reject;
      }),
    );
    t.live.unnameModerator.mockRejectedValue(new Error('down'));
    await name(host, a, false);
    t.hooks().forceEnd(STREAM, 'ended');
    await flush();
    slow.fail?.(new Error('down'));
    await flush();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(idle);
    expect(t.live.unnameModerator).toHaveBeenCalledTimes(2);
  });

  it('M28 when the stage cannot be read, a moderator is told UNAVAILABLE for a removal and for the switch', async () => {
    const t = setup();
    const { mod, a } = await modRoom(t);
    t.guests.current.mockRejectedValue(new Error('down'));
    say(mod, { type: 'kick', viewerId: selfId(a) });
    say(mod, { type: 'comments', on: false });
    await flush();
    expect(errors(mod)).toEqual(['UNAVAILABLE', 'UNAVAILABLE']);
    expect(a.closedWith).toBeNull();
  });

  it('Q22 a question stays when its author leaves: whoever comes in with a block with them reads null', async () => {
    const t = setup();
    blocked(t, 'bob', ['ana']);
    const host = await host4(t);
    const ana = await viewer4(t, 'ana');
    await ask(ana, 'Asked and gone');
    ana.close();
    const bob = await viewer4(t, 'bob');
    const cleo = await viewer4(t, 'cleo');
    say(host, { type: 'question-show', id: questionId(host, 'Asked and gone') });
    await flush();
    expect(shownOf(bob)).toEqual([null]);
    expect(shownOf(cleo)).toEqual([expect.objectContaining({ text: 'Asked and gone' })]);
  });

  it('M29 a person whose blocks are still loading is not in a moderator list or count, nor missed when they leave', async () => {
    const t = setup();
    const wait = deferred<Set<string>>();
    t.live.blockedAmong.mockImplementation(async (id: string, ids: string[]) => {
      if (id === 'c') return wait.promise;
      // As the database: c and the moderator have a block.
      return id === 'mod' && ids.includes('c') ? new Set(['c']) : new Set<string>();
    });
    t.live.moderatorsOf.mockResolvedValue(['mod']);
    const host = await host4(t);
    const mod = await viewer4(t, 'mod');
    const joining = viewer4(t, 'c');
    await flush();
    // Somebody else comes in meanwhile: the list and the count go out again.
    const d = await viewer4(t, 'd');
    await vi.advanceTimersByTimeAsync(1_100);
    const last = mod.of('viewers').at(-1) as { count: number; list: { nickname: string }[] };
    expect(last.list.map((row) => row.nickname)).toEqual(['mod', 'd']);
    expect(last.count).toBe(2);
    expect(mod.of('viewers').every((m) => m.count !== 3)).toBe(true);
    wait.resolve(new Set(['mod']));
    const c = await joining;
    await vi.advanceTimersByTimeAsync(1_100);
    // After admission the person with a block stays out of the list, the count and the leaving.
    const after = mod.of('viewers').at(-1) as { count: number; list: { nickname: string }[] };
    expect(after.list.map((row) => row.nickname)).toEqual(['mod', 'd']);
    c.close();
    d.close();
    expect(mod.of('viewer-left')).toEqual([{ type: 'viewer-left', viewerId: selfId(d) }]);
    expect(host.of('viewer-left')).toHaveLength(2);
  });

  it('M30 somebody who leaves before they were admitted is no viewer-left for a moderator', async () => {
    const t = setup();
    const wait = deferred<Set<string>>();
    t.live.blockedAmong.mockImplementation(async (id: string) =>
      id === 'c' ? wait.promise : new Set<string>(),
    );
    t.live.moderatorsOf.mockResolvedValue(['mod']);
    await host4(t);
    const mod = await viewer4(t, 'mod');
    const joining = viewer4(t, 'c');
    await flush();
    const sockets = (t.gateway as unknown as { connections: Set<{ socket: FakeSocket }> })
      .connections;
    [...sockets].at(-1)!.socket.close();
    wait.resolve(new Set());
    await joining;
    await flush();
    expect(mod.of('viewer-left')).toEqual([]);
  });

  it('M25 the closed room carries the moderators and who wrote each line, for the report of a comment', async () => {
    const t = setup();
    const { mod, a } = await modRoom(t);
    say(a, { type: 'comment', text: 'Report me' });
    await flush();
    const id = String(mod.of('comment')[0]?.id);
    expect(t.hooks().commentAuthorOf(STREAM, id)).toBe('a');
    const closed = t.hooks().forceEnd(STREAM, 'ended');
    expect(closed?.moderators.has('mod')).toBe(true);
    expect(closed?.authors.get(id)).toBe('a');
    expect(t.hooks().commentAuthorOf(STREAM, id)).toBeNull();
  });

  it('H1 a host of protocol 4 removes by commentId; a host below 4 cannot send it', async () => {
    const t = setup();
    const host = await host4(t);
    const a = await viewer4(t, 'a');
    say(a, { type: 'comment', text: 'Remove me' });
    await flush();
    const id = String(host.of('comment')[0]?.id);
    const old = await t.host(3);
    say(old, { type: 'kick', commentId: id });
    await flush();
    expect(a.closedWith).toBeNull();
    const modern = await host4(t);
    say(modern, { type: 'kick', commentId: id, block: true });
    await flush();
    expect(a.closedWith).toBe(4003);
    expect(t.live.blockViewerFromLive).toHaveBeenCalledWith(HOST, 'a', 'a');
  });
});

describe('SwipeLiveGateway: a practice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('PR1 the host of protocol 4 reads practice in `ready`; a page below 4 reads nothing of it', async () => {
    const practice = setup();
    practice.live.isPractice.mockResolvedValue(true);
    expect((await host4(practice)).of('ready')[0]).toMatchObject({ practice: true });

    const real = setup();
    expect((await host4(real)).of('ready')[0]).toMatchObject({ practice: false });

    const old = setup();
    old.live.isPractice.mockResolvedValue(true);
    expect(
      (
        await old.connect(
          { userId: HOST, hostId: HOST, role: 'host', nickname: 'host', sfu: true },
          3,
        )
      ).of('ready')[0],
    ).not.toHaveProperty('practice');
    expect(old.live.isPractice).not.toHaveBeenCalled();
  });

  it('PR2 `ready` is read after the host is in the room: a go that comes meanwhile reaches the socket, and `ready` follows it', async () => {
    const t = setup();
    const status = deferred<boolean>();
    t.live.isPractice.mockReturnValue(status.promise);
    const host = await host4(t);
    expect(host.of('ready')).toEqual([]);
    // The host is in the room already, so the host socket hears the Live.
    t.hooks().hostLive(STREAM);
    status.resolve(false);
    await flush();
    expect(host.sent.map((m) => m.type).slice(0, 2)).toEqual(['live', 'ready']);
    expect(host.of('ready')[0]).toMatchObject({ practice: false });
  });

  it('PR3 `live` goes to the host only, and nowhere when the host is not connected', async () => {
    const t = setup();
    const host = await host4(t);
    const viewer = await viewer4(t, 'v1');
    t.hooks().hostLive(STREAM);
    expect(host.of('live')).toEqual([{ type: 'live' }]);
    expect(viewer.of('live')).toEqual([]);
    expect(() => t.hooks().hostLive('another-stream')).not.toThrow();
  });

  it('PR4 a host who leaves while their `ready` is being read gets none', async () => {
    const t = setup();
    const status = deferred<boolean>();
    t.live.isPractice.mockReturnValue(status.promise);
    const host = await host4(t);
    host.close();
    status.resolve(true);
    await flush();
    expect(host.of('ready')).toEqual([]);
  });

  it('PR5 a room closed while it is read says nothing more than the end', async () => {
    const t = setup();
    const status = deferred<boolean>();
    t.live.isPractice.mockReturnValue(status.promise);
    const host = await host4(t);
    t.hooks().forceEnd(STREAM, 'host-ended');
    status.resolve(true);
    await flush();
    expect(host.of('ready')).toEqual([]);
    expect(host.of('ended')).toHaveLength(1);
  });
});

describe('SwipeLiveGateway: the counters of the summary', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const none = { hearts: 0, comments: 0 };

  it('writes the hearts the host was shown and the comments delivered as one increment every 30 seconds', async () => {
    const t = setup();
    await t.host(2);
    const a = await t.viewer('a', STREAM, 2);
    const c = await t.viewer('c', STREAM, 2);
    t.say(a, { type: 'hearts', n: 3 });
    t.say(c, { type: 'hearts', n: 2 });
    t.say(a, { type: 'comment', text: 'hello' });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(t.live.writeCounts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(t.live.writeCounts).toHaveBeenCalledTimes(1);
    expect(t.live.writeCounts).toHaveBeenCalledWith(STREAM, { hearts: 5, comments: 1 });
    // Written once: the counters are back to zero and no timer waits.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(t.live.writeCounts).toHaveBeenCalledTimes(1);
    expect(t.hooks().takeCounts(STREAM)).toEqual(none);
  });

  it('counts the hearts of the window that reach the host, and a person the host blocks never gets one in', async () => {
    const t = setup();
    await t.host(2);
    blocked(t, 'a', [HOST]);
    const a = await t.viewer('a', STREAM, 2);
    const c = await t.viewer('c', STREAM, 2);
    t.say(a, { type: 'hearts', n: 3 });
    t.say(c, { type: 'hearts', n: 2 });
    await vi.advanceTimersByTimeAsync(400);
    expect(t.hooks().takeCounts(STREAM)).toEqual({ hearts: 2, comments: 0 });
  });

  it('leaves out a comment hidden by a hidden word, one the room refused and a joined line', async () => {
    const t = setup();
    t.hiddenWords.hasAny.mockResolvedValue(true);
    t.hiddenWords.matches.mockImplementation(async (_host, text) => text.includes('secret'));
    await t.host(2);
    const a = await t.viewer2('a', true);
    await vi.advanceTimersByTimeAsync(400);
    t.say(a, { type: 'comment', text: 'a secret word' });
    t.say(a, { type: 'comment', text: 'call me on 612345678' });
    await flush();
    expect(t.hooks().takeCounts(STREAM)).toEqual(none);
    t.say(a, { type: 'comment', text: 'a fine one' });
    await flush();
    expect(t.hooks().takeCounts(STREAM)).toEqual({ hearts: 0, comments: 1 });
  });

  it('opens no timer for nothing to write', async () => {
    const t = setup();
    await t.host(2);
    const before = vi.getTimerCount();
    expect(t.hooks().returnCounts(STREAM, none)).toBe(true);
    expect(vi.getTimerCount()).toBe(before);
  });

  it('keeps the counters of a write that failed and adds them to the next one', async () => {
    const t = setup();
    await t.host(2);
    const a = await t.viewer('a', STREAM, 2);
    t.live.writeCounts.mockRejectedValueOnce(new Error('database down'));
    t.say(a, { type: 'hearts', n: 2 });
    await vi.advanceTimersByTimeAsync(30_500);
    expect(t.live.writeCounts).toHaveBeenCalledTimes(1);
    t.say(a, { type: 'hearts', n: 1 });
    await vi.advanceTimersByTimeAsync(30_500);
    expect(t.live.writeCounts).toHaveBeenCalledTimes(2);
    expect(t.live.writeCounts).toHaveBeenLastCalledWith(STREAM, { hearts: 3, comments: 0 });
  });

  it('gives the last counters to whoever ends the Live once, and the closed room holds none', async () => {
    const t = setup();
    await t.host(2);
    const a = await t.viewer('a', STREAM, 2);
    t.say(a, { type: 'hearts', n: 4 });
    t.say(a, { type: 'comment', text: 'bye' });
    await vi.advanceTimersByTimeAsync(400);
    expect(t.hooks().takeCounts(STREAM)).toEqual({ hearts: 4, comments: 1 });
    // A second end finds nothing left, and the 30-second timer has nothing to write.
    expect(t.hooks().takeCounts(STREAM)).toEqual(none);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.live.writeCounts).not.toHaveBeenCalled();
  });

  it('hands back what a closing room still holds, and returns counts only to a room that exists', async () => {
    const t = setup();
    await t.host(2);
    const a = await t.viewer('a', STREAM, 2);
    t.say(a, { type: 'hearts', n: 4 });
    await vi.advanceTimersByTimeAsync(400);
    expect(t.hooks().returnCounts(STREAM, { hearts: 1, comments: 2 })).toBe(true);
    const info = t.hooks().forceEnd(STREAM, 'ended');
    expect(info?.counts).toEqual({ hearts: 5, comments: 2 });
    expect(t.hooks().returnCounts(STREAM, { hearts: 1, comments: 0 })).toBe(false);
    expect(t.hooks().takeCounts(STREAM)).toEqual(none);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.live.writeCounts).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveGateway: protocol 5 (the recording)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a page below 5 that meets a recorded Live is told RELOAD and closed with 4010', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: true, recording: false });
    for (const v of [1, 2, 3, 4]) {
      const viewer = await viewer4(t, `old${v}`, v);
      expect(errors(viewer)).toEqual(['RELOAD']);
      expect(viewer.closedWith).toBe(4010);
      expect(viewer.of('ready')).toEqual([]);
    }
    const host = await host4(t);
    expect(errors(host)).toEqual(['RELOAD']);
    expect(host.closedWith).toBe(4010);
  });

  it('a page below 5 enters a Live that is not recorded as always', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: false, recording: false });
    const viewer = await viewer4(t, 'a');
    expect(errors(viewer)).toEqual([]);
    expect(viewer.closedWith).toBeNull();
    expect(viewer.of('ready')[0]).not.toHaveProperty('record');
    expect(viewer.of('ready')[0]).not.toHaveProperty('recording');
  });

  it('ready says record and recording to a page of 5, to the host and to a viewer', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: true, recording: true });
    const host = await host4(t, 5);
    const viewer = await viewer4(t, 'a', 5);
    expect(host.of('ready')[0]).toMatchObject({ v: 5, record: true, recording: true });
    expect(viewer.of('ready')[0]).toMatchObject({ v: 5, record: true, recording: true });
  });

  it('a Live that has no row says false and false to a page of 5', async () => {
    const t = setup();
    const viewer = await viewer4(t, 'a', 5);
    expect(viewer.of('ready')[0]).toMatchObject({ record: false, recording: false });
  });

  it('recording { on } goes to every socket of 5 and to none below', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: false, recording: false });
    const host = await host4(t, 5);
    const v5 = await viewer4(t, 'a', 5);
    const v4 = await viewer4(t, 'b', 4);
    t.hooks().recordingChanged(STREAM, true);
    t.hooks().recordingChanged(STREAM, false);
    expect(host.of('recording').map((m) => m.on)).toEqual([true, false]);
    expect(v5.of('recording').map((m) => m.on)).toEqual([true, false]);
    expect(v4.of('recording')).toEqual([]);
    expect(() => t.hooks().recordingChanged('no-such-live', true)).not.toThrow();
  });

  it('a change that comes while the blocks are being read is in the ready, and nothing is read again', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: true, recording: false });
    await host4(t, 5);
    const pending: ((value: Set<string>) => void)[] = [];
    t.live.blockedAmong.mockImplementation(
      () => new Promise<Set<string>>((resolve) => pending.push(resolve)),
    );
    const viewer = await viewer4(t, 'late', 5);
    expect(viewer.of('ready')).toHaveLength(0);
    t.hooks().recordingChanged(STREAM, true);
    pending.forEach((resolve) => resolve(new Set()));
    await flush();
    expect(viewer.of('ready')[0]).toMatchObject({ record: true, recording: true });
    // One read for the socket, made before the room's checks: nothing awaits after the last of them.
    expect(t.live.recordingOf).toHaveBeenCalledTimes(2);
  });

  it('a room that was told recording false says so even if the read said true', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: true, recording: true });
    await host4(t, 5);
    t.hooks().recordingChanged(STREAM, false);
    const viewer = await viewer4(t, 'a', 5);
    expect(viewer.of('ready')[0]).toMatchObject({ record: true, recording: false });
  });

  it('nothing is awaited between the last check and ready: a viewer who closes, or a host who goes, is not announced', async () => {
    const t = setup();
    t.live.recordingOf.mockResolvedValue({ record: true, recording: true });
    await host4(t, 5);
    const calls: number[] = [];
    t.live.recordingOf.mockImplementation(async () => {
      calls.push(1);
      return { record: true, recording: true };
    });
    await viewer4(t, 'a', 5);
    // The one read of each socket is the first thing after the ticket: no second one follows the checks.
    expect(calls).toHaveLength(1);
    const host2 = await t.connect(
      {
        userId: 'other-host',
        hostId: 'other-host',
        role: 'host',
        nickname: 'h2',
        sfu: true,
        streamId: 'other-stream',
      },
      5,
    );
    expect(calls).toHaveLength(2);
    expect(host2.of('ready')).toHaveLength(1);
  });
});
