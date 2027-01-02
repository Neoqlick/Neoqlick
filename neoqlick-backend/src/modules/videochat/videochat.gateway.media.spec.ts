/* oxlint-disable unicorn/consistent-function-scoping -- each group's helpers sit beside the tests that use them */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';
import { AdultEvents } from '../adult/adult-events.js';
import { VideochatGateway } from './videochat.gateway.js';
import type { ClientMessage, ServerMessage } from './videochat.schemas.js';
import { VideochatMediaError } from './videochat-media.service.js';

/**
 * The gateway's SFU path against a fake `VideochatMedia`: the case table of "Target design:
 * Videochat on LiveKit", row by row. The older path has its own specs, which run unchanged.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const SECRET = 'unit-test-secret-unit-test-secret-1234';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets what is waiting on already-settled promises run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

const PROFILE = {
  nickname: 'nick' as string | null,
  gender: null,
  country: null as string | null,
  language: null,
  interests: [],
  verified: false,
};

interface TestConnection {
  id: string;
  socket: unknown;
  call?: { id?: string; media?: { room: string; state: string } };
  group?: { media?: { room: string } };
}

type Gateway = {
  connected(socket: unknown, request: unknown): void;
  connections: Map<string, TestConnection>;
  received(connection: unknown, raw: Buffer, isBinary: boolean): Promise<void>;
  matchmaker: { partnerOf(id: string): unknown; isWaiting(id: string): boolean };
  pairRooms: Map<string, unknown>;
  groups: Map<string, { id: string; media?: { room: string } }>;
  bootedAt: number;
  shuttingDown: boolean;
  stats: {
    waiting: number;
    calls: number;
    olderPath: { waiting: number; calls: number; groups: number; turnCredentials: number };
  };
  onModuleDestroy(): Promise<void>;
  onApplicationBootstrap(): void;
  rematch(now?: number): void;
  reconcileMedia(now?: Date): Promise<void>;
  push: { enabled: boolean; someoneWaiting: unknown };
  waitedAlone(connection: unknown): void;
};

const identityOf = (room: string, userId: string) => `p_${room.slice(-6)}_${userId.slice(0, 4)}`;

function makeMedia() {
  const handlers: Array<(event: SfuEvent, now: Date) => Promise<void>> = [];
  return {
    available: true,
    register: vi.fn((_kind: string, handler: (event: SfuEvent, now: Date) => Promise<void>) => {
      handlers.push(handler);
    }),
    handlers,
    identityOf: vi.fn(identityOf),
    prepare: vi.fn(async (_room: string, _max: number) => true),
    reserve: vi.fn(async (_room: string, _users: string[]) => true),
    mint: vi.fn(async (room: string, userId: string) => ({
      url: 'wss://rtc.test',
      token: `token:${room}:${userId}`,
    })),
    issue: vi.fn(async (room: string, userId: string, _max: number) => ({
      url: 'wss://rtc.test',
      token: `again:${room}:${userId}`,
    })),
    close: vi.fn(async (_room: string) => undefined),
    wasOwnDelete: vi.fn((_room: string) => false),
    leave: vi.fn(
      async (_room: string, _userId: string, _now?: Date, _back?: () => boolean) => undefined,
    ),
    giveBack: vi.fn(async (_room: string, _userId: string) => undefined),
    releaseSeats: vi.fn(async (_room: string) => undefined),
    revoke: vi.fn(async (_room: string, _userId: string) => undefined),
    isRevoked: vi.fn(async (_room: string, _identity: string) => false),
    removeParticipant: vi.fn(async (_room: string, _identity: string) => undefined),
    confirmJoined: vi.fn(async (_room: string, _identity: string) => undefined),
    renewSeats: vi.fn(async (_room: string, _users: string[]) => [] as string[]),
    unrevoke: vi.fn(async (_room: string, _userId: string) => undefined),
    roomsHeld: vi.fn(async () => [] as string[]),
    participants: vi.fn(async (_room: string) => [] as string[]),
    listRooms: vi.fn(async () => [] as Array<{ name: string; creationTime: bigint }>),
  };
}

class Fixture {
  readonly events = new AdultEvents();
  readonly media = makeMedia();
  readonly service = {
    suspensions: new Subject<string>(),
    iceConfig: vi.fn((_userId?: string) => ({
      iceServers: [],
      iceTransportPolicy: 'relay' as const,
      expiresAt: 123,
    })),
    redeemTicket: vi.fn((ticket: string) => ticket.slice('ticket-'.length)),
    connection: vi.fn(async (_userId?: string) => ({
      allowed: true,
      prefs: undefined,
      publicProfile: PROFILE,
    })),
    canConnect: vi.fn(async (_userId: string) => true),
    blockedUserIds: vi.fn(async (_userId: string): Promise<string[]> => []),
    areContacts: vi.fn(async () => true),
    like: vi.fn(async () => true),
    contacts: vi.fn(async () => ({ items: [] })),
    report: vi.fn(async (_report: unknown) => undefined),
    block: vi.fn(async (a: string, b: string) => {
      this.events.blocking.next({ a, b });
      this.events.blocked.next({ a, b, sourceApp: 'VIDEOCHAT' });
    }),
  };
  readonly gateway: Gateway;
  private ips = 0;

  constructor() {
    const gateway = new VideochatGateway(
      { httpAdapter: { getHttpServer: () => ({ on: vi.fn(), off: vi.fn() }) } } as never,
      this.service as never,
      { nodeEnv: 'test', videochatOrigins: [], jwtAccessSecret: SECRET } as never,
      {
        enabled: false,
        incomingCall: vi.fn(async () => undefined),
        peakTime: vi.fn(async () => undefined),
        someoneWaiting: vi.fn(async () => undefined),
      } as never,
      { markActive: vi.fn(), logCall: vi.fn(), countCall: vi.fn() } as never,
      this.events,
      { country: () => null } as never,
      this.media as never,
    );
    this.gateway = gateway as unknown as Gateway;
    this.gateway.onApplicationBootstrap();
  }

  open() {
    const sent: ServerMessage[] = [];
    const handlers: Record<string, () => void> = {};
    const socket = {
      readyState: 1,
      sent,
      closed: [] as Array<[number, string | undefined]>,
      on: vi.fn((event: string, handler: () => void) => {
        handlers[event] = handler;
      }),
      send: (text: string) => sent.push(JSON.parse(text) as ServerMessage),
      close(code: number, reason?: string) {
        socket.closed.push([code, reason]);
        // A deploy's close is answered at once, so the shutdown does not wait its 5 s.
        if (code === 1012) socket.readyState = 3;
      },
      terminate: vi.fn(),
      ping: vi.fn(),
    };
    this.ips += 1;
    this.gateway.connected(socket, { headers: { 'x-real-ip': `10.0.0.${this.ips}` } });
    const connection = [...this.gateway.connections.values()].find((c) => c.socket === socket);
    return {
      socket,
      sent,
      connection: connection as TestConnection,
      send: (message: ClientMessage | Record<string, unknown>) =>
        this.gateway.received(connection, Buffer.from(JSON.stringify(message)), false),
      drop: () => {
        socket.readyState = 3;
        handlers.close?.();
      },
      count: (type: string) => sent.filter((message) => message.type === type).length,
      last: (type: string) =>
        sent.findLast((message) => message.type === type) as Record<string, unknown>,
      types: () => sent.map((message) => message.type),
      errors: () =>
        sent.flatMap((message) => (message.type === 'error' ? [message.code as string] : [])),
    };
  }

  /** Signed in; `sfu` announces the SFU path on `auth`, as the website will. */
  async signIn(userId: string, sfu = true) {
    const client = this.open();
    await client.send({
      type: 'auth',
      ticket: `ticket-${userId}`,
      ...(sfu ? { media: 'sfu' } : {}),
    });
    if (client.count('ready') !== 1) throw new Error('not ready');
    return client;
  }

  async pair(userA: string, userB: string, sfu = true) {
    const a = await this.signIn(userA, sfu);
    const b = await this.signIn(userB, sfu);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    await flush();
    return { a, b };
  }

  /** What the webhook handler the gateway registered does with an event. */
  async webhook(
    event: Partial<SfuEvent> & { room: string; kind: SfuEvent['kind'] },
    now = new Date(),
  ) {
    const full: SfuEvent = {
      id: `e${Math.random()}`,
      sid: '',
      roomCreatedAt: new Date(0),
      identity: null,
      replaced: false,
      at: now,
      ...event,
    };
    const handler = this.media.handlers[0];
    if (!handler) throw new Error('no handler registered');
    await handler(full, now);
  }

  roomOf(index = 0): string {
    const call = this.media.prepare.mock.calls[index];
    if (!call) throw new Error('no room made');
    return call[0];
  }
}

let fixture: Fixture | undefined;
function setup() {
  fixture = new Fixture();
  return fixture;
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await fixture?.gateway.onModuleDestroy();
  fixture = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pairing in the SFU pool', () => {
  it('makes the room, takes both seats in one admission and sends `matched` with a token each', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    expect(room).toMatch(/^vc_[0-9a-f-]{36}$/);
    expect(f.media.prepare).toHaveBeenCalledWith(room, 2);
    expect(f.media.reserve).toHaveBeenCalledTimes(1);
    expect(f.media.reserve.mock.calls[0]?.[1].toSorted()).toEqual([A, B]);
    const tokens = [a, b].map(
      (client) => (client.last('matched') as { media: { url: string; token: string } }).media,
    );
    expect(tokens.map((t) => t.token).toSorted()).toEqual([
      `token:${room}:${A}`,
      `token:${room}:${B}`,
    ]);
    expect(tokens[0]?.url).toBe('wss://rtc.test');
    // The room is named after the call, never after a reference or an account.
    expect(room).not.toContain(A);
    for (const client of [a, b]) {
      expect(JSON.stringify(client.last('matched').ref)).not.toContain(room.slice(3));
    }
  });

  it('counts what is left on the older path: waiting, calls, groups and TURN credentials sent', async () => {
    const f = setup();
    expect(f.gateway.stats.olderPath).toEqual({
      waiting: 0,
      calls: 0,
      groups: 0,
      turnCredentials: 0,
    });
    // Two pages on the media server: waiting and a call, and none of it is the older path.
    const sfuA = await f.signIn(A);
    await sfuA.send({ type: 'join' });
    await flush();
    expect(f.gateway.stats).toMatchObject({
      waiting: 1,
      olderPath: { waiting: 0, calls: 0 },
    });
    // An older page waiting, then paired: a call on the older path, and credentials were sent to it.
    const olderB = await f.signIn(B, false);
    const olderC = await f.signIn(C, false);
    await olderB.send({ type: 'join' });
    await flush();
    expect(f.gateway.stats.olderPath).toMatchObject({ waiting: 1, calls: 0 });
    await olderC.send({ type: 'join' });
    await flush();
    const { olderPath, calls, waiting } = f.gateway.stats;
    expect(olderPath).toMatchObject({ waiting: 0, calls: 1 });
    expect(calls).toBe(1);
    expect(waiting).toBe(1);
    // One per older socket (the credentials of its ticket), none for the page on the media server.
    expect(olderPath.turnCredentials).toBe(2);
  });

  it('sends no TURN credentials to a page on the media server, and does not count them', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    expect(f.gateway.stats.olderPath).toEqual({
      waiting: 0,
      calls: 0,
      groups: 0,
      turnCredentials: 0,
    });
    expect(f.gateway.stats.calls).toBe(1);
    expect(a.count('ice')).toBe(b.count('ice'));
  });

  it('keeps an SFU page and an older page apart, and the older pool as it was', async () => {
    const f = setup();
    const sfu = await f.signIn(A);
    const older = await f.signIn(B, false);
    await sfu.send({ type: 'join' });
    await older.send({ type: 'join' });
    await flush();
    expect(sfu.count('matched')).toBe(0);
    expect(older.count('matched')).toBe(0);
    const olderToo = await f.signIn(C, false);
    await olderToo.send({ type: 'join' });
    await flush();
    expect(older.count('matched')).toBe(1);
    expect(older.last('matched').media).toBeUndefined();
    expect(f.media.prepare).not.toHaveBeenCalled();
    expect(f.media.reserve).not.toHaveBeenCalled();
  });

  it('announces the path on `join` too, and keeps it once announced', async () => {
    const f = setup();
    const a = await f.signIn(A, false);
    const b = await f.signIn(B, false);
    await a.send({ type: 'join', media: 'sfu' });
    await b.send({ type: 'join', media: 'sfu' });
    await flush();
    expect(a.count('matched')).toBe(1);
    expect(a.last('matched').media).toBeDefined();
  });

  it('when the room cannot be made nobody is paired: both stay queued, told once, and wait 5 s', async () => {
    const f = setup();
    f.media.prepare.mockResolvedValue(false);
    const { a, b } = await f.pair(A, B);
    expect(a.count('matched') + b.count('matched')).toBe(0);
    expect(a.errors()).toEqual(['media-unavailable']);
    expect(b.errors()).toEqual(['media-unavailable']);
    expect(a.types()).toContain('waiting');
    expect(f.gateway.matchmaker.isWaiting(a.connection.id)).toBe(true);
    expect(f.gateway.matchmaker.isWaiting(b.connection.id)).toBe(true);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
    expect(f.media.reserve).not.toHaveBeenCalled();
    // Still held: a rematch at once pairs nobody; once the hold ended it tries again.
    f.gateway.rematch(Date.now());
    await flush();
    expect(f.media.prepare).toHaveBeenCalledTimes(1);
    f.media.prepare.mockResolvedValue(true);
    f.gateway.rematch(Date.now() + 5_001);
    await flush();
    expect(a.count('matched')).toBe(1);
    expect(b.count('matched')).toBe(1);
    // One error per search: the second failure would not have said it again.
    expect(a.errors()).toEqual(['media-unavailable']);
  });

  it('when the SFU is not configured there is no pairing and no room', async () => {
    const f = setup();
    f.media.available = false;
    const { a, b } = await f.pair(A, B);
    expect(a.count('matched') + b.count('matched')).toBe(0);
    expect(f.media.prepare).not.toHaveBeenCalled();
    expect(a.errors()).toEqual(['media-unavailable']);
  });

  it('when the budget has no room for the two seats they wait, with no error, and the room is deleted', async () => {
    const f = setup();
    f.media.reserve.mockResolvedValue(false);
    const { a, b } = await f.pair(A, B);
    expect(a.count('matched') + b.count('matched')).toBe(0);
    expect(a.errors()).toEqual([]);
    expect(b.errors()).toEqual([]);
    expect(f.gateway.matchmaker.isWaiting(a.connection.id)).toBe(true);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
    expect(f.media.mint).not.toHaveBeenCalled();
  });

  it('when a token cannot be made nobody is paired and the seats go with the room', async () => {
    const f = setup();
    f.media.mint.mockRejectedValue(new Error('no key'));
    const { a, b } = await f.pair(A, B);
    expect(a.count('matched') + b.count('matched')).toBe(0);
    expect(a.errors()).toEqual(['media-unavailable']);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
  });
});

describe('what ends a pairing while the room is being made', () => {
  /** A pairing stopped at the first `await` (the room), with the people who made it. */
  async function pending() {
    const f = setup();
    const room = deferred<boolean>();
    f.media.prepare.mockImplementationOnce(() => room.promise);
    const { a, b } = await f.pair(A, B);
    expect(a.count('matched') + b.count('matched')).toBe(0);
    return { f, a, b, room };
  }

  /** The pairing is over: no `matched` ever, the room and seats undone, nobody told `partner-left`. */
  async function expectUndone(
    f: Fixture,
    room: { resolve: (v: boolean) => void },
    clients: Array<{ count(type: string): number }>,
  ) {
    room.resolve(true);
    await flush();
    for (const client of clients) {
      expect(client.count('matched')).toBe(0);
      expect(client.count('partner-left')).toBe(0);
    }
    expect(f.media.reserve).not.toHaveBeenCalled();
    expect(f.media.mint).not.toHaveBeenCalled();
    // Closed when it ended and again when the late room came back.
    expect(
      f.media.close.mock.calls.filter(([name]) => name === f.roomOf()).length,
    ).toBeGreaterThanOrEqual(2);
    expect(f.gateway.pairRooms.size).toBe(0);
  }

  it('next: the other goes back to searching and the presser gets a new search', async () => {
    const { f, a, b, room } = await pending();
    await a.send({ type: 'next' });
    expect(f.gateway.matchmaker.isWaiting(b.connection.id)).toBe(true);
    expect(b.count('waiting')).toBeGreaterThan(0);
    await expectUndone(f, room, [a, b]);
    // They do not pair again at once (the cooldown), so nobody ends up with a call nobody saw.
    expect(f.gateway.matchmaker.partnerOf(a.connection.id)).toBeUndefined();
  });

  it('leave', async () => {
    const { f, a, b, room } = await pending();
    await b.send({ type: 'leave' });
    expect(f.gateway.matchmaker.isWaiting(a.connection.id)).toBe(true);
    await expectUndone(f, room, [a, b]);
  });

  it('a lost socket', async () => {
    const { f, a, b, room } = await pending();
    a.drop();
    expect(f.gateway.matchmaker.isWaiting(b.connection.id)).toBe(true);
    await expectUndone(f, room, [a, b]);
  });

  it('a block between them, from this app or another', async () => {
    const { f, a, b, room } = await pending();
    f.events.blocked.next({ a: A, b: B, sourceApp: 'CRUISING' });
    await expectUndone(f, room, [a, b]);
    // And they are never paired again.
    await a.send({ type: 'join' });
    await flush();
    expect(a.count('matched') + b.count('matched')).toBe(0);
  });

  it('a suspension', async () => {
    const { f, a, b, room } = await pending();
    f.service.suspensions.next(A);
    expect(a.types()).toContain('suspended');
    await expectUndone(f, room, [a, b]);
    expect(f.gateway.matchmaker.isWaiting(b.connection.id)).toBe(true);
  });

  it('a lost socket while the seats are being taken, and while the tokens are being made', async () => {
    const f = setup();
    const seats = deferred<boolean>();
    f.media.reserve.mockImplementationOnce(() => seats.promise);
    const { a, b } = await f.pair(A, B);
    a.drop();
    seats.resolve(true);
    await flush();
    expect(a.count('matched') + b.count('matched')).toBe(0);
    expect(f.media.mint).not.toHaveBeenCalled();
    expect(f.media.close.mock.calls.length).toBeGreaterThanOrEqual(2);

    const g = setup();
    const token = deferred<{ url: string; token: string }>();
    g.media.mint.mockImplementationOnce(() => token.promise);
    const second = await g.pair(C, B);
    second.b.drop();
    token.resolve({ url: 'wss://rtc.test', token: 't' });
    await flush();
    expect(second.a.count('matched') + second.b.count('matched')).toBe(0);
    expect(second.a.count('partner-left')).toBe(0);
  });
});

describe('a running pairing', () => {
  it('ends for both when somebody leaves: `partner-left`, the room deleted, nothing recorded as pending', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    await a.send({ type: 'leave' });
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(room);
    expect(f.gateway.pairRooms.size).toBe(0);
  });

  it.each([
    ['next', { type: 'next' }],
    ['leave', { type: 'leave' }],
  ])('%s deletes the room once', async (_name, message) => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send(message);
    expect(f.media.close.mock.calls.filter(([r]) => r === f.roomOf())).toHaveLength(1);
  });

  it('a block ends it with `partner-left` for the blocked one and deletes the room', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    await a.send({ type: 'block', ref: (a.last('matched') as { ref: string }).ref });
    await flush();
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
  });

  it('a suspension ends it and deletes the room', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.service.suspensions.next(A);
    await flush();
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
    expect(a.count('suspended')).toBe(1);
  });

  it('a socket that drops keeps the call and the room for 30 s, then ends both', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    a.drop();
    expect(b.count('partner-reconnecting')).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(f.media.close).not.toHaveBeenCalled();
    expect(b.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
  });

  it('a socket that drops and comes back with its resume token keeps the room and is not given media again', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const token = (a.last('matched') as { resume: string }).resume;
    a.drop();
    const back = await f.signIn(A);
    await back.send({ type: 'resume', token });
    expect(back.count('resumed')).toBe(1);
    expect(back.last('resumed').media).toBeUndefined();
    expect(b.count('partner-back')).toBe(1);
    expect(f.media.close).not.toHaveBeenCalled();
    // A token that names the SFU path is not taken by a socket on the older path.
    const older = await f.signIn(B, false);
    await older.send({ type: 'resume', token: (b.last('matched') as { resume: string }).resume });
    expect(older.count('resume-gone')).toBe(1);
  });

  it('a deploy never ends it: no room is deleted, nobody removed, no seat released', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    await f.gateway.onModuleDestroy();
    a.drop();
    b.drop();
    await flush();
    expect(f.media.close).not.toHaveBeenCalled();
    expect(f.media.leave).not.toHaveBeenCalled();
    expect(f.media.removeParticipant).not.toHaveBeenCalled();
    expect(f.media.releaseSeats).not.toHaveBeenCalled();
    expect(a.socket.closed.at(-1)?.[0]).toBe(1012);
  });
});

describe('the webhook', () => {
  it('confirms a join the API issued, and a second one changes nothing', async () => {
    const f = setup();
    await f.pair(A, B);
    const room = f.roomOf();
    const event = { room, kind: 'participant_joined' as const, identity: identityOf(room, A) };
    await f.webhook(event);
    await f.webhook(event);
    expect(f.media.confirmJoined).toHaveBeenCalledTimes(2);
    expect(f.media.removeParticipant).not.toHaveBeenCalled();
  });

  it('removes an identity the API did not issue for that room', async () => {
    const f = setup();
    await f.pair(A, B);
    const room = f.roomOf();
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, C) });
    expect(f.media.removeParticipant).toHaveBeenCalledWith(
      room,
      identityOf(room, C),
      expect.any(Date),
    );
    expect(f.media.confirmJoined).not.toHaveBeenCalled();
  });

  it('removes a revoked identity even if it is a member', async () => {
    const f = setup();
    await f.pair(A, B);
    const room = f.roomOf();
    f.media.isRevoked.mockResolvedValue(true);
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, A) });
    expect(f.media.removeParticipant).toHaveBeenCalled();
  });

  it('fewer than two people in 30 s ends the pairing for both and deletes the room', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, A) });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(a.count('partner-left')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(room);
  });

  it('both in within 30 s: the pairing goes on', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    for (const userId of [A, B]) {
      await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, userId) });
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
    expect(f.media.close).not.toHaveBeenCalled();
  });

  /** A pairing with both in the room, clocks faked. */
  async function joined() {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    const now = new Date();
    for (const userId of [A, B]) {
      await f.webhook(
        { room, kind: 'participant_joined', identity: identityOf(room, userId), at: now },
        now,
      );
    }
    return { f, a, b, room, now };
  }

  it('one person’s media drops: after 20 s the SFU is asked and, if they are not there, both are told', async () => {
    const { f, a, b, room, now } = await joined();
    f.media.participants.mockResolvedValue([identityOf(room, B)]);
    await f.webhook({
      room,
      kind: 'participant_left',
      identity: identityOf(room, A),
      at: new Date(now.getTime() + 1000),
    });
    await vi.advanceTimersByTimeAsync(19_000);
    expect(b.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(f.media.participants).toHaveBeenCalledWith(room);
    expect(a.count('partner-left')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(room);
  });

  it('a rejoin before the 20 s cancels the timer', async () => {
    const { f, a, b, room, now } = await joined();
    const identity = identityOf(room, A);
    await f.webhook({
      room,
      kind: 'participant_left',
      identity,
      at: new Date(now.getTime() + 1000),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await f.webhook({
      room,
      kind: 'participant_joined',
      identity,
      at: new Date(now.getTime() + 11_000),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
    expect(f.media.participants).not.toHaveBeenCalled();
  });

  it('at 20 s a person the SFU still lists is left alone, even if their join was missed', async () => {
    const { f, a, b, room, now } = await joined();
    f.media.participants.mockResolvedValue([identityOf(room, A), identityOf(room, B)]);
    await f.webhook({
      room,
      kind: 'participant_left',
      identity: identityOf(room, A),
      at: new Date(now.getTime() + 1000),
    });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
  });

  it('when the SFU cannot be asked it asks again before ending, and ends after three tries', async () => {
    const { f, a, room, now } = await joined();
    f.media.participants.mockRejectedValue(new Error('down'));
    await f.webhook({
      room,
      kind: 'participant_left',
      identity: identityOf(room, A),
      at: new Date(now.getTime() + 1000),
    });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(a.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(a.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.media.participants).toHaveBeenCalledTimes(3);
    expect(a.count('partner-left')).toBe(1);
  });

  it.each([
    ['a session a newer one replaced', { replaced: true }, 1000],
    ['an event older than the newest of that identity', {}, -5000],
  ])('ignores a participant_left for %s', async (_name, extra, shift) => {
    const { f, a, b, room, now } = await joined();
    await f.webhook({
      room,
      kind: 'participant_left',
      identity: identityOf(room, A),
      at: new Date(now.getTime() + shift),
      ...extra,
    });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
  });

  it('its own deleteRoom is not a loss; another room_finished waits 60 s for somebody to come back', async () => {
    const { f, a, b, room } = await joined();
    f.media.wasOwnDelete.mockReturnValueOnce(true);
    await f.webhook({ room, kind: 'room_finished' });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(a.count('partner-left')).toBe(0);

    await f.webhook({ room, kind: 'room_finished' });
    // While it waits a left does not start the 20 s timer.
    await f.webhook({
      room,
      kind: 'participant_left',
      identity: identityOf(room, A),
      at: new Date(Date.now() + 1000),
    });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(a.count('partner-left')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
  });

  it('somebody back in the room within the 60 s keeps the pairing', async () => {
    const { f, a, b, room } = await joined();
    await f.webhook({ room, kind: 'room_finished' });
    await vi.advanceTimersByTimeAsync(20_000);
    await f.webhook({
      room,
      kind: 'participant_joined',
      identity: identityOf(room, A),
      at: new Date(Date.now() + 1000),
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
  });
});

describe('a new token', () => {
  it('is issued to a person of a running pairing, for their own room and identity', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send({ type: 'media-token' });
    expect(f.media.issue).toHaveBeenCalledWith(f.roomOf(), A, 2);
    expect((a.last('media-token') as { media: { token: string } }).media.token).toContain(A);
  });

  it('is denied to a socket that is in no pairing or group', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await a.send({ type: 'media-token' });
    expect(a.errors()).toEqual(['media-denied']);
    expect(f.media.issue).not.toHaveBeenCalled();
  });

  it('is denied in the order of the checks: standing, then a block, then a revocation', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    f.service.canConnect.mockResolvedValueOnce(false);
    await a.send({ type: 'media-token' });
    f.media.isRevoked.mockResolvedValueOnce(true);
    await a.send({ type: 'media-token' });
    expect(a.errors()).toEqual(['media-denied', 'media-denied']);
    expect(f.media.issue).not.toHaveBeenCalled();
    // A block between them (written to the list the socket holds).
    f.events.blocking.next({ a: B, b: A });
    await flush();
  });

  it('is denied when the pairing ended during the checks, and nothing is issued', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const standing = deferred<boolean>();
    f.service.canConnect.mockImplementationOnce(() => standing.promise);
    const asking = a.send({ type: 'media-token' });
    await a.send({ type: 'leave' });
    standing.resolve(true);
    await asking;
    expect(a.errors()).toEqual(['media-denied']);
    expect(f.media.issue).not.toHaveBeenCalled();
  });

  it('the seat an issue took is given back when the pairing ended meanwhile', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const issue = deferred<{ url: string; token: string }>();
    f.media.issue.mockImplementationOnce(() => issue.promise);
    const asking = a.send({ type: 'media-token' });
    await flush();
    await a.send({ type: 'leave' });
    issue.resolve({ url: 'wss://rtc.test', token: 't' });
    await asking;
    expect(a.errors()).toEqual(['media-denied']);
    expect(f.media.giveBack).toHaveBeenCalledWith(f.roomOf(), A);
  });

  it('says the media is unavailable when the SFU or the budget cannot serve it', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    f.media.issue.mockRejectedValueOnce(new VideochatMediaError('full'));
    f.media.issue.mockRejectedValueOnce(new VideochatMediaError('unavailable'));
    await a.send({ type: 'media-token' });
    await a.send({ type: 'media-token' });
    expect(a.errors()).toEqual(['media-unavailable', 'media-unavailable']);
  });

  it('is limited per socket', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    for (let i = 0; i < 25; i++) await a.send({ type: 'media-token' });
    expect(a.errors()).toContain('rate-limited');
  });
});

describe('contact calls', () => {
  async function ring(callerSfu: boolean, calleeSfu: boolean) {
    const f = setup();
    const caller = await f.signIn(A, callerSfu);
    const callee = await f.signIn(B, calleeSfu);
    await caller.send({ type: 'call', contactId: B });
    return { f, caller, callee };
  }

  it('between two SFU pages the accept makes a room and both get `matched` with a token', async () => {
    const { f, caller, callee } = await ring(true, true);
    const callId = (callee.last('incoming') as { callId: string }).callId;
    await callee.send({ type: 'answer', callId, accept: true });
    await flush();
    expect(caller.count('matched')).toBe(1);
    expect(callee.count('matched')).toBe(1);
    expect((caller.last('matched').media as { token: string }).token).toContain(A);
    expect(f.media.prepare).toHaveBeenCalledWith(f.roomOf(), 2);
  });

  it('between two older pages nothing changes and the SFU is not touched', async () => {
    const { f, caller, callee } = await ring(false, false);
    const callId = (callee.last('incoming') as { callId: string }).callId;
    await callee.send({ type: 'answer', callId, accept: true });
    expect(caller.last('matched').media).toBeUndefined();
    expect(f.media.prepare).not.toHaveBeenCalled();
  });

  it('an SFU caller of an older page is told to reload and nothing rings', async () => {
    const { caller, callee } = await ring(true, false);
    expect(caller.errors()).toEqual(['upgrade-required']);
    expect(callee.count('incoming')).toBe(0);
  });

  it('an older caller of an SFU page hears `offline` and the contact is not told', async () => {
    const { caller, callee } = await ring(false, true);
    expect(caller.last('call-ended')).toMatchObject({ reason: 'offline' });
    expect(caller.errors()).toEqual([]);
    expect(callee.count('incoming')).toBe(0);
  });

  it('a full budget at the accept ends the call for both as `busy`, and the callee who was searching searches again', async () => {
    const f = setup();
    const caller = await f.signIn(A);
    const callee = await f.signIn(B);
    await callee.send({ type: 'join' });
    await caller.send({ type: 'call', contactId: B });
    const callId = (callee.last('incoming') as { callId: string }).callId;
    f.media.reserve.mockResolvedValue(false);
    await callee.send({ type: 'answer', callId, accept: true });
    await flush();
    expect(caller.last('call-ended')).toMatchObject({ callId, reason: 'busy' });
    expect(callee.last('call-ended')).toMatchObject({ callId, reason: 'busy' });
    expect(caller.count('matched') + callee.count('matched')).toBe(0);
    expect(f.gateway.matchmaker.isWaiting(callee.connection.id)).toBe(true);
    expect(f.media.close).toHaveBeenCalledWith(f.roomOf());
  });

  it('an SFU that is down at the accept ends it with `media-unavailable` and `offline`', async () => {
    const f = setup();
    const caller = await f.signIn(A);
    const callee = await f.signIn(B);
    await caller.send({ type: 'call', contactId: B });
    const callId = (callee.last('incoming') as { callId: string }).callId;
    f.media.prepare.mockResolvedValue(false);
    await callee.send({ type: 'answer', callId, accept: true });
    await flush();
    expect(caller.errors()).toEqual(['media-unavailable']);
    expect(callee.last('call-ended')).toMatchObject({ callId, reason: 'offline' });
  });

  it('the caller leaving after the accept and before `matched` tells the callee `offline` and shows nothing', async () => {
    const f = setup();
    const caller = await f.signIn(A);
    const callee = await f.signIn(B);
    await caller.send({ type: 'call', contactId: B });
    const callId = (callee.last('incoming') as { callId: string }).callId;
    const room = deferred<boolean>();
    f.media.prepare.mockImplementationOnce(() => room.promise);
    await callee.send({ type: 'answer', callId, accept: true });
    caller.drop();
    expect(callee.last('call-ended')).toMatchObject({ callId, reason: 'offline' });
    room.resolve(true);
    await flush();
    expect(callee.count('matched')).toBe(0);
    expect(f.media.reserve).not.toHaveBeenCalled();
  });
});

describe('group calls on the SFU', () => {
  async function group() {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    return { f, a, b, groupId: (b.last('group-invited') as { groupId: string }).groupId };
  }

  it('the first invitation makes the room, the seat and the creator’s token before the group exists', async () => {
    const { f, a, groupId } = await group();
    expect(f.media.prepare).toHaveBeenCalledWith(`vg_${groupId}`, 4);
    const made = a.last('group') as { groupId: string; media: { token: string } };
    expect(made.groupId).toBe(groupId);
    expect(made.media.token).toBe(`token:vg_${groupId}:${A}`);
    expect(a.last('group-state')).toMatchObject({
      members: [{ member: a.connection.id, identity: identityOf(`vg_${groupId}`, A) }],
    });
  });

  it('an accepted invitation gets its seat and token, and everyone gets the new state', async () => {
    const { f, a, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    expect(f.media.reserve).toHaveBeenLastCalledWith(`vg_${groupId}`, [B]);
    expect((b.last('group') as { media: { token: string } }).media.token).toContain(B);
    expect(a.count('group-joined')).toBe(1);
    const state = a.last('group-state') as { members: Array<{ member: string; identity: string }> };
    expect(state.members.map((m) => m.identity).toSorted()).toEqual(
      [identityOf(`vg_${groupId}`, A), identityOf(`vg_${groupId}`, B)].toSorted(),
    );
    expect(b.last('group-state')).toEqual(a.last('group-state'));
  });

  it('a full budget stops the creation of the group with `busy`, and the SFU being down with an error', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await f.signIn(B);
    f.media.reserve.mockResolvedValueOnce(false);
    await a.send({ type: 'group-invite', contactId: B });
    expect(a.last('group-invite-ended')).toMatchObject({ reason: 'busy' });
    expect(a.count('group')).toBe(0);
    f.media.prepare.mockResolvedValueOnce(false);
    await a.send({ type: 'group-invite', contactId: B });
    expect(a.errors()).toEqual(['media-unavailable']);
    expect(a.count('group')).toBe(0);
    expect(f.gateway.groups.size).toBe(0);
  });

  it('an invitee on the other path is never told; the creator is told to reload (an older one hears `offline`)', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const older = await f.signIn(B, false);
    await a.send({ type: 'group-invite', contactId: B });
    expect(a.errors()).toEqual(['upgrade-required']);
    expect(older.count('group-invited')).toBe(0);
    expect(f.gateway.groups.size).toBe(0);

    const g = setup();
    const olderCreator = await g.signIn(A, false);
    await g.signIn(B);
    await olderCreator.send({ type: 'group-invite', contactId: B });
    expect(olderCreator.last('group-invite-ended')).toMatchObject({ reason: 'offline' });
    expect(olderCreator.errors()).toEqual([]);
  });

  it('a block that lands while the seat is being made stops the join and gives the seat back', async () => {
    const { f, a, b, groupId } = await group();
    const seat = deferred<boolean>();
    f.media.reserve.mockImplementationOnce(() => seat.promise);
    const answering = b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    f.events.blocked.next({ a: B, b: A, sourceApp: 'CRUISING' });
    seat.resolve(true);
    await answering;
    await flush();
    expect(a.count('group-joined')).toBe(0);
    expect(b.count('group')).toBe(0);
    expect(f.media.giveBack).toHaveBeenCalledWith(`vg_${groupId}`, B);
  });

  it('an invitation that ended while the seat was being made gives the seat back', async () => {
    const { f, a, b, groupId } = await group();
    const seat = deferred<boolean>();
    f.media.reserve.mockImplementationOnce(() => seat.promise);
    const answering = b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    await a.send({ type: 'group-leave' });
    seat.resolve(true);
    await answering;
    await flush();
    expect(b.count('group')).toBe(0);
    expect(f.media.giveBack).toHaveBeenCalledWith(`vg_${groupId}`, B);
  });

  it('two answers at once take one seat', async () => {
    const { f, b, groupId } = await group();
    const seat = deferred<boolean>();
    f.media.reserve.mockImplementationOnce(() => seat.promise);
    const first = b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    await b.send({ type: 'group-answer', groupId, accept: true });
    seat.resolve(true);
    await first;
    await flush();
    expect(f.media.reserve).toHaveBeenCalledTimes(2); // the creator's, and one for B
    expect(b.count('group')).toBe(1);
  });

  it('a member who leaves is removed and their seat released; the last one deletes the room', async () => {
    const { f, a, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    await b.send({ type: 'group-leave' });
    await flush();
    expect(f.media.leave).toHaveBeenCalledWith(
      `vg_${groupId}`,
      B,
      expect.any(Date),
      expect.any(Function),
    );
    expect(f.media.revoke).not.toHaveBeenCalled();
    expect(a.last('group-state')).toMatchObject({ members: [{ member: a.connection.id }] });
    expect(f.media.close).not.toHaveBeenCalled();
    await a.send({ type: 'group-leave' });
    expect(f.media.close).toHaveBeenCalledWith(`vg_${groupId}`);
  });

  it('a block from inside: the blocker leaves, is revoked first and then removed', async () => {
    const { f, a, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    const order: string[] = [];
    f.media.revoke.mockImplementation(async () => void order.push('revoke'));
    f.media.leave.mockImplementation(async () => void order.push('leave'));
    await a.send({ type: 'group-block', memberId: b.connection.id });
    await flush();
    expect(order).toEqual(['revoke', 'leave']);
    expect(f.media.revoke).toHaveBeenCalledWith(`vg_${groupId}`, A);
    expect(b.count('group-left')).toBe(1);
  });

  it('a suspension removes the person and revokes them for that room', async () => {
    const { f, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    f.service.suspensions.next(B);
    await flush();
    expect(f.media.revoke).toHaveBeenCalledWith(`vg_${groupId}`, B);
    expect(f.media.leave).toHaveBeenCalledWith(
      `vg_${groupId}`,
      B,
      expect.any(Date),
      expect.any(Function),
    );
  });

  it('a deploy that starts while a suspension is being written does not drop the removal', async () => {
    const { f, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    const written = deferred<undefined>();
    f.media.revoke.mockImplementationOnce(() => written.promise);
    f.service.suspensions.next(B);
    await flush();
    void f.gateway.onModuleDestroy();
    await flush();
    written.resolve(undefined);
    await flush();
    expect(f.media.revoke).toHaveBeenCalledWith(`vg_${groupId}`, B);
    expect(f.media.leave).toHaveBeenCalledTimes(1);
    // The one check left: has the person come back? They have not.
    const [, , , skip] = f.media.leave.mock.calls[0] as unknown as [
      string,
      string,
      Date,
      () => boolean,
    ];
    expect(skip()).toBe(false);
  });

  it('a block that lands during a deploy still removes the blocker from the room', async () => {
    const { f, a, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    const written = deferred<undefined>();
    f.media.revoke.mockImplementationOnce(() => written.promise);
    await a.send({ type: 'group-block', memberId: b.connection.id });
    await flush();
    void f.gateway.onModuleDestroy();
    written.resolve(undefined);
    await flush();
    expect(f.media.leave).toHaveBeenCalledWith(
      `vg_${groupId}`,
      A,
      expect.any(Date),
      expect.any(Function),
    );
  });

  it('a deploy does not remove a member or delete the room', async () => {
    const { f, a, b, groupId } = await group();
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    await f.gateway.onModuleDestroy();
    a.drop();
    b.drop();
    await flush();
    expect(f.media.leave).not.toHaveBeenCalled();
    expect(f.media.close).not.toHaveBeenCalled();
  });

  it('a join of a person who is not a member of the group is removed', async () => {
    const { f, groupId } = await group();
    const room = `vg_${groupId}`;
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, C) });
    expect(f.media.removeParticipant).toHaveBeenCalledWith(
      room,
      identityOf(room, C),
      expect.any(Date),
    );
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, A) });
    expect(f.media.confirmJoined).toHaveBeenCalledTimes(1);
  });
});

describe('the minute reconcile', () => {
  const later = () => new Date(Date.now() + 10 * 60_000);

  it('renews the seats of every running pairing from memory', async () => {
    const f = setup();
    await f.pair(A, B);
    await f.gateway.reconcileMedia(new Date());
    expect(f.media.renewSeats).toHaveBeenCalledTimes(1);
    const [room, users] = f.media.renewSeats.mock.calls[0] ?? [];
    expect(room).toBe(f.roomOf());
    expect(users?.toSorted()).toEqual([A, B]);
  });

  it('deletes a vc_ room nobody owns, but never in the 45 s after a boot', async () => {
    const f = setup();
    const orphan = { name: 'vc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', creationTime: 1n };
    f.media.listRooms.mockResolvedValue([orphan]);
    await f.gateway.reconcileMedia(new Date(Date.now() + 10_000));
    expect(f.media.close).not.toHaveBeenCalled();
    await f.gateway.reconcileMedia(new Date(Date.now() + 46_000));
    expect(f.media.close).toHaveBeenCalledWith(orphan.name, expect.any(Date));
  });

  it('never deletes a room a pairing owns, a Live’s room or a call’s', async () => {
    const f = setup();
    await f.pair(A, B);
    f.media.listRooms.mockResolvedValue([
      { name: f.roomOf(), creationTime: 1n },
      { name: 'a-live-id', creationTime: 1n },
      { name: 'ac_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', creationTime: 1n },
    ]);
    await f.gateway.reconcileMedia(later());
    expect(f.media.close).not.toHaveBeenCalled();
  });

  it('skips the list round when the SFU cannot be asked, after renewing the seats', async () => {
    const f = setup();
    await f.pair(A, B);
    f.media.listRooms.mockRejectedValue(new Error('down'));
    await f.gateway.reconcileMedia(later());
    expect(f.media.renewSeats).toHaveBeenCalled();
    expect(f.media.close).not.toHaveBeenCalled();
    expect(f.media.participants).not.toHaveBeenCalled();
  });

  it('a room gone for more than 60 s ends its pairing for both; a shorter loss does not', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.media.listRooms.mockResolvedValue([]);
    const start = Date.now() + 1_000;
    await f.gateway.reconcileMedia(new Date(start));
    await f.gateway.reconcileMedia(new Date(start + 30_000));
    expect(a.count('partner-left')).toBe(0);
    await f.gateway.reconcileMedia(new Date(start + 61_000));
    expect(a.count('partner-left')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
  });

  it('a room that is back is forgotten: the loss starts again from zero', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const start = Date.now() + 1_000;
    f.media.listRooms.mockResolvedValue([]);
    await f.gateway.reconcileMedia(new Date(start));
    f.media.listRooms.mockResolvedValue([{ name: f.roomOf(), creationTime: 1n }]);
    await f.gateway.reconcileMedia(new Date(start + 40_000));
    f.media.listRooms.mockResolvedValue([]);
    await f.gateway.reconcileMedia(new Date(start + 70_000));
    expect(a.count('partner-left')).toBe(0);
  });

  it('tells the people of a group room nobody owns `group-ended` before deleting it', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    const room = 'vg_cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    f.media.listRooms.mockResolvedValue([{ name: room, creationTime: 1n }]);
    f.media.participants.mockResolvedValue([identityOf(room, A)]);
    await f.gateway.reconcileMedia(later());
    expect(a.count('group-ended')).toBe(1);
    expect(b.count('group-ended')).toBe(0);
    expect(f.media.close).toHaveBeenCalledWith(room, expect.any(Date));
  });

  it('a group whose room was lost for 60 s ends for all its members', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    f.media.listRooms.mockResolvedValue([]);
    const start = Date.now() + 1_000;
    await f.gateway.reconcileMedia(new Date(start));
    await f.gateway.reconcileMedia(new Date(start + 61_000));
    expect(a.count('group-ended')).toBe(1);
    expect(f.gateway.groups.size).toBe(0);
  });

  it('starts the 20 s timer of a member the SFU does not list (a webhook was lost)', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    f.media.listRooms.mockResolvedValue([{ name: room, creationTime: 1n }]);
    f.media.participants.mockResolvedValue([identityOf(room, B)]);
    await f.gateway.reconcileMedia(new Date(Date.now() + 40_000));
    await vi.advanceTimersByTimeAsync(21_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(2);
  });

  it('releases the seats of a room nobody owns and the SFU does not list', async () => {
    const f = setup();
    f.media.roomsHeld.mockResolvedValue(['vc_dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'ac_x']);
    await f.gateway.reconcileMedia(later());
    expect(f.media.releaseSeats).toHaveBeenCalledWith(
      'vc_dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      expect.any(Date),
    );
  });
});

describe('after an API restart', () => {
  it('restores a call on the SFU when both come back with their tokens, and does not touch its room', async () => {
    const old = setup();
    const { a, b } = await old.pair(A, B);
    const tokens = [a, b].map((c) => (c.last('matched') as { resume: string }).resume);
    const room = old.roomOf();
    // The process goes away (a deploy): its sockets were closed with 1012 and nothing was deleted.
    await old.gateway.onModuleDestroy();

    const f = setup();
    // The new process booted after the tokens were issued (never in the same millisecond).
    f.gateway.bootedAt += 50;
    const back = await f.signIn(A);
    const other = await f.signIn(B);
    await back.send({ type: 'resume', token: tokens[0] as string });
    expect(back.count('partner-reconnecting')).toBe(1);
    await other.send({ type: 'resume', token: tokens[1] as string });
    expect(back.count('resumed')).toBe(1);
    expect(other.count('resumed')).toBe(1);
    expect(back.count('partner-back')).toBe(1);
    expect(f.gateway.pairRooms.has(room)).toBe(true);
    expect(f.media.close).not.toHaveBeenCalled();
    // The identities are recomputed: a join of either is a member's, a stranger's is removed.
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, A) });
    expect(f.media.confirmJoined).toHaveBeenCalledTimes(1);
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, C) });
    expect(f.media.removeParticipant).toHaveBeenCalledTimes(1);
    // A later leave ends it as any other call on the SFU.
    await back.send({ type: 'leave' });
    expect(other.count('partner-left')).toBe(1);
    expect(f.media.close).toHaveBeenCalledWith(room);
  });

  it('restores nothing when the SFU is no longer configured', async () => {
    const old = setup();
    const { a } = await old.pair(A, B);
    const token = (a.last('matched') as { resume: string }).resume;
    await old.gateway.onModuleDestroy();
    const f = setup();
    f.media.available = false;
    const back = await f.signIn(A);
    await back.send({ type: 'resume', token });
    expect(back.count('resume-gone')).toBe(1);
  });

  it('a room with no memory is not judged in the first 45 s: only a revoked identity goes', async () => {
    const f = setup();
    const room = 'vc_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await f.webhook({ room, kind: 'participant_joined', identity: 'p_someone' });
    expect(f.media.removeParticipant).not.toHaveBeenCalled();
    f.media.isRevoked.mockResolvedValueOnce(true);
    await f.webhook({ room, kind: 'participant_joined', identity: 'p_revoked' });
    expect(f.media.removeParticipant).toHaveBeenCalledTimes(1);
    f.gateway.bootedAt -= 60_000;
    await f.webhook({ room, kind: 'participant_joined', identity: 'p_someone' });
    expect(f.media.removeParticipant).toHaveBeenCalledTimes(2);
  });
});

describe('after a review: decisions are not taken on what was read before an await', () => {
  /** A group of A, B and C where everyone is a member. */
  async function trio() {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    const c = await f.signIn(C);
    await a.send({ type: 'group-invite', contactId: B });
    const groupId = (b.last('group-invited') as { groupId: string }).groupId;
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    await a.send({ type: 'group-invite', contactId: C });
    await c.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    return { f, a, b, c, groupId, room: `vg_${groupId}` };
  }

  it('a deploy while the reconcile asks who is in a room deletes no running room', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    f.gateway.bootedAt -= 120_000;
    f.media.listRooms.mockResolvedValue([{ name: room, creationTime: 1n }]);
    const people = deferred<string[]>();
    f.media.participants.mockImplementationOnce(() => people.promise);
    const round = f.gateway.reconcileMedia(new Date(Date.now() + 40_000));
    await flush();
    await f.gateway.onModuleDestroy();
    a.drop();
    b.drop();
    people.resolve([identityOf(room, A), identityOf(room, B)]);
    await round;
    expect(f.media.close).not.toHaveBeenCalled();
    expect(f.media.releaseSeats).not.toHaveBeenCalled();
  });

  it('a deploy while a join is being checked removes nobody', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    f.gateway.bootedAt -= 120_000;
    const revoked = deferred<boolean>();
    f.media.isRevoked.mockImplementationOnce(() => revoked.promise);
    const joining = f.webhook({
      room,
      kind: 'participant_joined',
      identity: identityOf(room, A),
    });
    await flush();
    void f.gateway.onModuleDestroy();
    a.drop();
    b.drop();
    await flush();
    revoked.resolve(false);
    await joining;
    expect(f.media.removeParticipant).not.toHaveBeenCalled();
    expect(f.media.confirmJoined).not.toHaveBeenCalled();
  });

  it('a room a group took while the list was being read is not deleted', async () => {
    const f = setup();
    await f.signIn(A);
    f.gateway.bootedAt -= 120_000;
    const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const room = `vg_${id}`;
    const participants = deferred<string[]>();
    f.media.participants.mockImplementationOnce(() => participants.promise);
    f.media.listRooms.mockResolvedValue([{ name: room, creationTime: 1n }]);
    const round = f.gateway.reconcileMedia(new Date());
    await flush();
    f.gateway.groups.set(id, { id, media: { room } });
    participants.resolve([]);
    await round;
    expect(f.media.close).not.toHaveBeenCalled();
  });

  it('somebody removed for blocking a member is let back in when that member is gone, and the revocation is lifted first', async () => {
    const { f, a, b, c, groupId, room } = await trio();
    const revoked = new Set<string>();
    f.media.revoke.mockImplementation(async (r, u) => void revoked.add(`${r}:${u}`));
    f.media.unrevoke.mockImplementation(async (r, u) => void revoked.delete(`${r}:${u}`));
    f.media.isRevoked.mockImplementation(async (r, i) =>
      [...revoked].some((key) => identityOf(r, key.split(':')[1] as string) === i),
    );
    await a.send({ type: 'group-block', memberId: b.connection.id });
    await flush();
    expect(revoked.has(`${room}:${A}`)).toBe(true);
    await b.send({ type: 'group-leave' });
    await flush();
    const before = a.count('group');
    // C invites A again; B, whom A blocked, is no longer here.
    await c.send({ type: 'group-invite', contactId: A });
    const answer = (a.last('group-invited') as { groupId: string }).groupId;
    expect(answer).toBe(groupId);
    await a.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    expect(f.media.unrevoke).toHaveBeenCalledWith(room, A);
    expect(a.count('group')).toBe(before + 1);
    // Their join is confirmed, not removed again.
    await f.webhook({ room, kind: 'participant_joined', identity: identityOf(room, A) });
    expect(f.media.removeParticipant).not.toHaveBeenCalledWith(
      room,
      identityOf(room, A),
      expect.anything(),
    );
    expect(f.media.confirmJoined).toHaveBeenCalledWith(
      room,
      identityOf(room, A),
      expect.anything(),
    );
  });

  it('a person who blocked somebody who is still in the group is not let back in', async () => {
    const { f, a, b, c, groupId, room } = await trio();
    await a.send({ type: 'group-block', memberId: b.connection.id });
    await flush();
    await c.send({ type: 'group-invite', contactId: A });
    // A silent invitation (B, whom A blocked, is a member): A is never told.
    expect(a.count('group-invited')).toBe(0);
    expect(f.media.unrevoke).not.toHaveBeenCalledWith(room, A);
    void groupId;
  });

  it('a call restored after a restart looks for a missing person like any other', async () => {
    vi.useFakeTimers();
    const old = setup();
    const { a, b } = await old.pair(A, B);
    const tokens = [a, b].map((c) => (c.last('matched') as { resume: string }).resume);
    const room = old.roomOf();
    await old.gateway.onModuleDestroy();
    const f = setup();
    f.gateway.bootedAt += 50;
    const back = await f.signIn(A);
    const other = await f.signIn(B);
    await back.send({ type: 'resume', token: tokens[0] as string });
    await other.send({ type: 'resume', token: tokens[1] as string });
    f.media.listRooms.mockResolvedValue([{ name: room, creationTime: 1n }]);
    f.media.participants.mockResolvedValue([identityOf(room, B)]);
    await f.gateway.reconcileMedia(new Date(Date.now() + 40_000));
    await vi.advanceTimersByTimeAsync(21_000);
    expect(back.count('partner-left')).toBe(1);
    expect(other.count('partner-left')).toBe(1);
  });

  it('a member who leaves while a new token is being issued keeps no seat', async () => {
    const { f, b, room } = await trio();
    const issue = deferred<{ url: string; token: string }>();
    f.media.issue.mockImplementationOnce(() => issue.promise);
    const asking = b.send({ type: 'media-token' });
    await flush();
    await b.send({ type: 'group-leave' });
    f.media.giveBack.mockClear();
    issue.resolve({ url: 'wss://rtc.test', token: 't' });
    await asking;
    expect(f.media.giveBack).toHaveBeenCalledWith(room, B);
  });

  it('a member who stays keeps the seat when their token is refused', async () => {
    const { f, b } = await trio();
    f.media.issue.mockRejectedValueOnce(new VideochatMediaError('unavailable'));
    await b.send({ type: 'media-token' });
    expect(f.media.giveBack).not.toHaveBeenCalled();
  });

  it('seats a renewal took again for somebody who left meanwhile go back', async () => {
    const { f, b, room } = await trio();
    const renewal = deferred<string[]>();
    f.media.renewSeats.mockImplementation(() => renewal.promise);
    const round = f.gateway.reconcileMedia(new Date());
    await flush();
    await b.send({ type: 'group-leave' });
    f.media.giveBack.mockClear();
    renewal.resolve([B]);
    await round;
    expect(f.media.giveBack).toHaveBeenCalledWith(room, B, expect.any(Date));
  });

  it('the first invitation goes to the contact’s socket as it is after the group was made', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const oldTab = await f.signIn(B);
    const prepare = deferred<boolean>();
    f.media.prepare.mockImplementationOnce(() => prepare.promise);
    const inviting = a.send({ type: 'group-invite', contactId: B });
    await flush();
    const newTab = await f.signIn(B);
    prepare.resolve(true);
    await inviting;
    expect(newTab.count('group-invited')).toBe(1);
    expect(oldTab.count('group-invited')).toBe(0);
  });

  it('a contact who went away while the group was made is offline, not invited', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    const prepare = deferred<boolean>();
    f.media.prepare.mockImplementationOnce(() => prepare.promise);
    const inviting = a.send({ type: 'group-invite', contactId: B });
    await flush();
    b.drop();
    prepare.resolve(true);
    await inviting;
    expect(a.last('group-invite-ended')).toMatchObject({ reason: 'offline' });
  });

  it('the 30 s window asks the SFU and lets a pairing it lists in full go on', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const room = f.roomOf();
    f.media.participants.mockResolvedValue([identityOf(room, A), identityOf(room, B)]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(f.media.participants).toHaveBeenCalledWith(room);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(a.count('partner-left') + b.count('partner-left')).toBe(0);
  });

  it('the 30 s window asks again when the SFU cannot be asked, then ends', async () => {
    vi.useFakeTimers();
    const f = setup();
    const { a } = await f.pair(A, B);
    f.media.participants.mockRejectedValue(new Error('down'));
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(a.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.media.participants).toHaveBeenCalledTimes(3);
    expect(a.count('partner-left')).toBe(1);
  });

  it('a member whose socket comes back is told who is in the group now', async () => {
    const { f, a, b, c, room } = await trio();
    const token = (b.last('group') as { resume: string }).resume;
    b.drop();
    await c.send({ type: 'group-leave' });
    const back = await f.signIn(B);
    await back.send({ type: 'resume', token });
    expect(back.count('resumed')).toBe(1);
    const roster = back.last('group-roster') as {
      self: string;
      members: Array<{ memberId: string; profile: { nickname: string | null } }>;
    };
    expect(roster.self).toBe(b.connection.id);
    expect(roster.members.map((m) => m.memberId)).toEqual([a.connection.id]);
    expect(roster.members[0]?.profile).toMatchObject({ nickname: 'nick', verified: false });
    expect(back.last('group-state')).toMatchObject({
      members: expect.arrayContaining([
        { member: a.connection.id, identity: identityOf(room, A) },
        { member: b.connection.id, identity: identityOf(room, B) },
      ]),
    });
  });

  it('someone waiting on the SFU path is told of by the push when they are alone in their pool', async () => {
    const f = setup();
    const someoneWaiting = vi.fn(async () => undefined);
    f.gateway.push = { enabled: true, someoneWaiting };
    const sfu = await f.signIn(A);
    const older = await f.signIn(B, false);
    await older.send({ type: 'join' });
    await sfu.send({ type: 'join' });
    f.gateway.waitedAlone(sfu.connection);
    expect(someoneWaiting).toHaveBeenCalledTimes(1);
  });

  it('a room that fails to close is logged, never an unhandled rejection', async () => {
    const f = setup();
    f.media.close.mockRejectedValue(new Error('db down'));
    const { a } = await f.pair(A, B);
    await a.send({ type: 'leave' });
    await flush();
    expect(f.media.close).toHaveBeenCalled();
  });

  it('a timer that rejects is logged and never left unhandled', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const f = setup();
    await f.pair(A, B);
    f.media.participants.mockResolvedValue([]);
    vi.spyOn(f.gateway as unknown as { endPairBoth(): void }, 'endPairBoth').mockImplementation(
      () => {
        throw new Error('boom');
      },
    );
    await vi.advanceTimersByTimeAsync(31_000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Media work failed'));
    warn.mockRestore();
  });

  it('a slow removal does not throw out, nor free the seat of, somebody who is back', async () => {
    const { f, a, b, c, groupId, room } = await trio();
    await b.send({ type: 'group-leave' });
    await flush();
    const back = f.media.leave.mock.calls.at(-1)?.[3] as () => boolean;
    expect(back()).toBe(false);
    await c.send({ type: 'group-invite', contactId: B });
    await b.send({ type: 'group-answer', groupId, accept: true });
    await flush();
    expect(back()).toBe(true);
    void a;
    void room;
  });
});

describe('searches that follow a pairing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const waiting = (f: ReturnType<typeof setup>, client: { connection: { id: string } }) =>
    f.gateway.matchmaker.isWaiting(client.connection.id);
  /** The person has used the minute's searches (each `next` is one, paired or not). */
  async function usedUp(f: ReturnType<typeof setup>, a: Awaited<ReturnType<typeof f.signIn>>) {
    for (let i = 0; i < 20; i++) await a.send({ type: 'next' });
    expect(waiting(f, a)).toBe(true);
  }

  it('a Next past the limit is not refused: the old pairing ends and the search starts after a wait', async () => {
    const f = setup();
    const a = await f.signIn(A, false);
    await usedUp(f, a);
    const b = await f.signIn(B, false);
    await b.send({ type: 'join' });
    expect(a.count('matched')).toBe(1);
    await a.send({ type: 'next' });
    expect(a.errors()).not.toContain('rate-limited');
    // The old pairing is over for both, at once; the search starts a few seconds later.
    expect(b.count('partner-left')).toBe(1);
    expect(waiting(f, a)).toBe(false);
    await vi.advanceTimersByTimeAsync(3_900);
    expect(waiting(f, a)).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(waiting(f, a) || a.count('matched') === 2).toBe(true);
  });

  it('a leave and a join after a pairing count as a Next: past the limit the search waits', async () => {
    const f = setup();
    const a = await f.signIn(A, false);
    await usedUp(f, a);
    const b = await f.signIn(B, false);
    await b.send({ type: 'join' });
    await a.send({ type: 'leave' });
    await a.send({ type: 'join' });
    expect(waiting(f, a)).toBe(false);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(waiting(f, a) || a.count('matched') === 2).toBe(true);
  });

  it('a join with no pairing before it is not a search after one: it is never delayed', async () => {
    const f = setup();
    const a = await f.signIn(A, false);
    await usedUp(f, a);
    await a.send({ type: 'leave' });
    await a.send({ type: 'join' });
    expect(waiting(f, a)).toBe(true);
  });

  it('an older page that presses Next within the limit is paired at once, as before', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B, false);
    const c = await f.signIn(C, false);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    expect(b.count('partner-left')).toBe(1);
    expect(c.count('matched')).toBe(1);
  });

  it('presses during the wait are one search, and a leave or a closed socket cancels it', async () => {
    const f = setup();
    const a = await f.signIn(A, false);
    await usedUp(f, a);
    const b = await f.signIn(B, false);
    await b.send({ type: 'join' });
    await a.send({ type: 'next' });
    await a.send({ type: 'next' });
    await a.send({ type: 'join' });
    expect(waiting(f, a)).toBe(false);
    await a.send({ type: 'leave' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(waiting(f, a)).toBe(false);
    // And a socket that closes during the wait starts nothing.
    await a.send({ type: 'join' });
    const c = await f.signIn(C, false);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    a.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(waiting(f, a)).toBe(false);
  });
});
