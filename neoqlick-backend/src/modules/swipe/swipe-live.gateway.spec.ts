import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpAdapterHost } from '@nestjs/core';
import type { AppConfigService } from '../../config/app-config.service.js';
import { LIVE_HOST_GRACE_MS } from './swipe-live.rules.js';
import { HEARTBEAT_MS, SwipeLiveGateway } from './swipe-live.gateway.js';
import type { LiveRoomHooks, LiveTicketPayload, SwipeLiveService } from './swipe-live.service.js';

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
    blockedAmong: vi.fn<(userId: string, ids: string[]) => Promise<Set<string>>>(
      async () => new Set<string>(),
    ),
  };
  const gateway = new SwipeLiveGateway(
    { httpAdapter: undefined } as unknown as HttpAdapterHost,
    { swipeOrigins: [], isProduction: false } as unknown as AppConfigService,
    live as unknown as SwipeLiveService,
  );
  gateway.onApplicationBootstrap();

  const connect = async (
    payload: Omit<LiveTicketPayload, 'expiresAt' | 'streamId' | 'verified'> & { streamId?: string },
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
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'auth', ticket })));
    await flush();
    return socket;
  };
  const host = () => connect({ userId: HOST, hostId: HOST, role: 'host', nickname: 'host' });
  const viewer = (userId: string, streamId = STREAM) =>
    connect({ userId, hostId: HOST, role: 'viewer', nickname: userId, streamId });

  return { gateway, live, hooks: () => hooks!, host, viewer, connect, say };
}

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
    await flush();
    for (const type of ['comment', 'react']) {
      expect(host.of(type)).toHaveLength(1);
      expect(c.of(type)).toHaveLength(1);
      expect(a.of(type)).toHaveLength(1);
      expect(b.of(type)).toHaveLength(0);
    }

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
});
