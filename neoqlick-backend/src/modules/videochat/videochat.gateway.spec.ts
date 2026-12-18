import { Logger, NotFoundException } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdultEvents } from '../adult/adult-events.js';
import { VideochatGateway } from './videochat.gateway.js';
import type { ClientMessage, ServerMessage } from './videochat.schemas.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const PROFILE = {
  nickname: 'nick' as string | null,
  gender: null,
  country: null as string | null,
  language: null,
  interests: [],
  verified: false,
};

type Gateway = {
  connected(socket: unknown, request: unknown): void;
  connections: Map<string, { id: string; socket: unknown }>;
  received(connection: unknown, raw: Buffer, isBinary: boolean): Promise<void>;
  byUser: Map<string, unknown>;
  matchmaker: {
    waitingCount: number;
    partnerOf(id: string): unknown;
    isWaiting(id: string): boolean;
  };
  disconnected(connection: unknown): void;
  onModuleDestroy(): void;
  onApplicationBootstrap(): void;
};

class Fixture {
  readonly events = new AdultEvents();
  readonly service = {
    suspensions: new Subject<string>(),
    iceConfig: vi.fn((_userId?: string) => ({
      iceServers: [{ urls: ['turn:turn.test:3478'], username: 'u', credential: 'c' }],
      iceTransportPolicy: 'relay' as const,
      expiresAt: 123,
    })),
    redeemTicket: vi.fn((ticket: string) => ticket.slice('ticket-'.length)),
    connection: vi.fn(async (_userId?: string) => ({
      allowed: true,
      prefs: undefined,
      publicProfile: PROFILE,
    })),
    blockedUserIds: vi.fn(async (_userId: string): Promise<string[]> => []),
    areContacts: vi.fn(async () => true),
    like: vi.fn(async () => true),
    contacts: vi.fn(async () => ({
      items: [
        { contactId: B, nickname: 'b' },
        { contactId: C, nickname: 'c' },
      ],
    })),
    report: vi.fn(async () => undefined),
    // As the real service: announced under the lock, `blocked` only once it is written.
    block: vi.fn(async (a: string, b: string) => {
      this.events.blocking.next({ a, b });
      this.events.blocked.next({ a, b, sourceApp: 'VIDEOCHAT' });
    }),
  };
  readonly statistics = { markActive: vi.fn(), logCall: vi.fn(), countCall: vi.fn() };
  readonly gateway: Gateway;
  private ips = 0;
  /** Country of an address, for the sockets that connect from it. */
  readonly countries: Record<string, string> = {};

  constructor() {
    const gateway = new VideochatGateway(
      { httpAdapter: { getHttpServer: () => ({ on: vi.fn(), off: vi.fn() }) } } as never,
      this.service as never,
      {
        nodeEnv: 'test',
        videochatOrigins: [],
        jwtAccessSecret: 'unit-test-secret-unit-test-secret-1234',
      } as never,
      { enabled: false } as never,
      this.statistics as never,
      this.events,
      { country: (ip: string) => this.countries[ip] ?? null } as never,
    );
    this.gateway = gateway as unknown as Gateway;
    this.gateway.onApplicationBootstrap();
  }

  /** A socket that is open but not yet signed in. */
  open() {
    const sent: ServerMessage[] = [];
    const socket = {
      readyState: 1,
      sent,
      closed: [] as number[],
      on: vi.fn(),
      send: (text: string) => sent.push(JSON.parse(text) as ServerMessage),
      close(code: number) {
        socket.closed.push(code);
      },
      terminate: vi.fn(),
      ping: vi.fn(),
    };
    this.ips += 1;
    this.gateway.connected(socket, { headers: { 'x-real-ip': `10.0.0.${this.ips}` } });
    const connection = [...this.gateway.connections.values()].find((c) => c.socket === socket);
    const client = {
      socket,
      sent,
      send: (message: ClientMessage | Record<string, unknown>) =>
        this.gateway.received(connection, Buffer.from(JSON.stringify(message)), false),
      types: () => sent.map((message) => message.type),
      count: (type: string) => sent.filter((message) => message.type === type).length,
      last: (type: string) =>
        sent.findLast((message) => message.type === type) as Record<string, unknown>,
    };
    return client;
  }

  async signIn(userId: string) {
    const client = this.open();
    await client.send({ type: 'auth', ticket: `ticket-${userId}` });
    if (!client.types().includes('ready')) throw new Error('not ready');
    return client;
  }

  /** Two signed-in people paired by random search. */
  async pair(userA: string, userB: string) {
    const a = await this.signIn(userA);
    const b = await this.signIn(userB);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    if (a.count('matched') !== 1 || b.count('matched') !== 1) throw new Error('not paired');
    return { a, b };
  }

  /** People in the random-search queue. */
  waiting() {
    return this.gateway.matchmaker.waitingCount;
  }

  /** Where the server holds a person: a call, the queue, a group, a ring, or nowhere. */
  position(client: { socket: unknown }) {
    const connection = this.connectionOf(client.socket) as unknown as {
      id: string;
      group?: unknown;
      ring?: string;
    };
    if (this.gateway.matchmaker.partnerOf(connection.id)) return 'call';
    if (this.gateway.matchmaker.isWaiting(connection.id)) return 'queue';
    if (connection.group) return 'group';
    if (connection.ring) return 'ring';
    return 'none';
  }

  connectionOf(socket: unknown) {
    return [...this.gateway.connections.values()].find((c) => c.socket === socket);
  }

  participantOf(userId: string) {
    return (this.gateway.byUser.get(userId) as { participant: { blocked: Set<string> } })
      .participant;
  }

  blockedElsewhere(a: string, b: string) {
    this.events.blocked.next({ a, b, sourceApp: 'CRUISING' });
  }
}

let fixture: Fixture | undefined;
function setup() {
  fixture = new Fixture();
  return fixture;
}
afterEach(() => {
  fixture?.gateway.onModuleDestroy();
  fixture = undefined;
});

/** Both directions: who blocked whom must not matter. */
const DIRECTIONS = [
  ['A blocks B', A, B],
  ['B blocks A', B, A],
] as const;

describe('block while signing in', () => {
  it.each(DIRECTIONS)(
    '%s while both read their lists: never paired',
    async (_n, blocker, blocked) => {
      const f = setup();
      const listA = deferred<string[]>();
      const listB = deferred<string[]>();
      f.service.blockedUserIds
        .mockImplementationOnce(() => listA.promise)
        .mockImplementationOnce(() => listB.promise);
      const a = f.open();
      const b = f.open();
      const signingA = a.send({ type: 'auth', ticket: `ticket-${A}` });
      const signingB = b.send({ type: 'auth', ticket: `ticket-${B}` });
      await vi.waitFor(() => expect(f.service.blockedUserIds).toHaveBeenCalledTimes(2));
      f.blockedElsewhere(blocker, blocked);
      // Both lists were read before the block committed.
      listA.resolve([]);
      listB.resolve([]);
      await Promise.all([signingA, signingB]);
      await a.send({ type: 'join' });
      await b.send({ type: 'join' });
      expect(a.count('matched')).toBe(0);
      expect(b.count('matched')).toBe(0);
    },
  );

  it.each(DIRECTIONS)(
    '%s while one reads the list: no call either way',
    async (_n, blocker, blocked) => {
      const f = setup();
      const a = await f.signIn(A);
      const list = deferred<string[]>();
      f.service.blockedUserIds.mockImplementationOnce(() => list.promise);
      const b = f.open();
      const signing = b.send({ type: 'auth', ticket: `ticket-${B}` });
      await vi.waitFor(() => expect(f.service.blockedUserIds).toHaveBeenCalledTimes(2));
      f.blockedElsewhere(blocker, blocked);
      list.resolve([]);
      await signing;
      await b.send({ type: 'call', contactId: A });
      await a.send({ type: 'call', contactId: B });
      expect(a.count('incoming')).toBe(0);
      expect(b.count('incoming')).toBe(0);
      await b.send({ type: 'group-invite', contactId: A });
      expect(a.count('group-invited')).toBe(0);
    },
  );

  it('a block committed before signing in comes with the list: never paired', async () => {
    const f = setup();
    const waiting = await f.signIn(A);
    f.service.blockedUserIds.mockImplementationOnce(async () => [A]);
    const other = await f.signIn(B);
    await waiting.send({ type: 'join' });
    await other.send({ type: 'join' });
    expect(other.count('matched')).toBe(0);
  });

  it.each(DIRECTIONS)('%s right after signing in: never paired', async (_n, blocker, blocked) => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    f.blockedElsewhere(blocker, blocked);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    expect(a.count('matched')).toBe(0);
  });

  it('fails closed when the block list cannot be read', async () => {
    const f = setup();
    f.service.blockedUserIds.mockRejectedValueOnce(new Error('db down'));
    const client = f.open();
    await client.send({ type: 'auth', ticket: `ticket-${A}` });
    expect(client.types()).not.toContain('ready');
    expect(client.socket.closed).toEqual([1011]);
    expect(f.gateway.byUser.size).toBe(0);
  });

  it('a second tab still signing in keeps the block that lands meanwhile', async () => {
    const f = setup();
    const first = await f.signIn(A);
    const other = await f.signIn(B);
    const list = deferred<string[]>();
    f.service.blockedUserIds.mockImplementationOnce(() => list.promise);
    const second = f.open();
    const signing = second.send({ type: 'auth', ticket: `ticket-${A}` });
    await vi.waitFor(() => expect(f.service.blockedUserIds).toHaveBeenCalledTimes(3));
    f.blockedElsewhere(B, A);
    list.resolve([]);
    await signing;
    expect(first.count('error')).toBe(1);
    await second.send({ type: 'join' });
    await other.send({ type: 'join' });
    expect(second.count('matched')).toBe(0);
  });
});

describe('block while a call is being set up', () => {
  it.each(DIRECTIONS)('call: %s while the contact is checked', async (_n, blocker, blocked) => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    const check = deferred<boolean>();
    f.service.areContacts.mockImplementationOnce(() => check.promise);
    const calling = a.send({ type: 'call', contactId: B });
    f.blockedElsewhere(blocker, blocked);
    check.resolve(true);
    await calling;
    expect(b.count('incoming')).toBe(0);
    expect(a.count('calling')).toBe(0);
    expect(a.last('error')).toEqual({ type: 'error', code: 'not-contact' });
  });

  it.each(DIRECTIONS)(
    'group invitation: %s while the contact is checked',
    async (_n, blocker, blocked) => {
      const f = setup();
      const a = await f.signIn(A);
      const b = await f.signIn(B);
      const check = deferred<boolean>();
      f.service.areContacts.mockImplementationOnce(() => check.promise);
      const inviting = a.send({ type: 'group-invite', contactId: B });
      f.blockedElsewhere(blocker, blocked);
      check.resolve(true);
      await inviting;
      expect(b.count('group-invited')).toBe(0);
      expect(a.count('group')).toBe(0);
    },
  );

  it.each(DIRECTIONS)('like: %s while it is written: no mutual', async (_n, blocker, blocked) => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const write = deferred<boolean>();
    f.service.like.mockImplementationOnce(() => write.promise);
    const liking = a.send({ type: 'like' });
    f.blockedElsewhere(blocker, blocked);
    write.resolve(true);
    await liking;
    expect(a.count('mutual')).toBe(0);
    expect(b.count('mutual')).toBe(0);
    // Answered like any like: nobody learns of the block from it.
    expect(a.count('liked')).toBe(1);
  });

  it.each(DIRECTIONS)('ringing call: %s ends it for both', async (_n, blocker, blocked) => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'call', contactId: B });
    const callId = (b.last('incoming') as { callId: string }).callId;
    f.blockedElsewhere(blocker, blocked);
    expect(a.last('call-ended')).toMatchObject({ reason: 'offline' });
    expect(b.last('call-ended')).toMatchObject({ reason: 'offline' });
    // "blocked" would make the client search again, even for someone who pressed Stop.
    expect(a.count('blocked')).toBe(0);
    expect(b.count('blocked')).toBe(0);
    expect(f.waiting()).toBe(0);
    await b.send({ type: 'answer', callId, accept: true });
    expect(a.count('matched')).toBe(0);
  });

  it.each(DIRECTIONS)(
    'ringing call: %s; a callee who was searching is paired again, never told blocked',
    async (_n, blocker, blocked) => {
      const f = setup();
      const a = await f.signIn(A);
      const b = await f.signIn(B);
      const c = await f.signIn(C);
      await b.send({ type: 'join' });
      await a.send({ type: 'call', contactId: B });
      await c.send({ type: 'join' });
      expect(c.count('matched')).toBe(0);
      f.blockedElsewhere(blocker, blocked);
      expect(b.count('matched')).toBe(1);
      expect(c.count('matched')).toBe(1);
      expect(b.count('blocked')).toBe(0);
      expect(a.count('blocked')).toBe(0);
    },
  );

  it('answering a ring whose people blocked each other ends it for both', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'call', contactId: B });
    const callId = (b.last('incoming') as { callId: string }).callId;
    // A block that is known but whose event has not ended the ring yet.
    f.participantOf(A).blocked.add(B);
    await b.send({ type: 'answer', callId, accept: true });
    expect(a.count('matched')).toBe(0);
    expect(b.count('matched')).toBe(0);
    expect(a.last('call-ended')).toMatchObject({ reason: 'offline' });
    expect(b.last('call-ended')).toMatchObject({ reason: 'offline' });
  });
});

describe('a block before its commit (the gap before the blocked event)', () => {
  it.each(DIRECTIONS)(
    '%s: nobody is paired, rung or invited, and a ring cannot be answered',
    async (_n, blocker, blocked) => {
      const f = setup();
      const a = await f.signIn(A);
      const b = await f.signIn(B);
      await a.send({ type: 'call', contactId: B });
      const callId = (b.last('incoming') as { callId: string }).callId;
      f.events.blocking.next({ a: blocker, b: blocked });
      // The write is not committed, so no `blocked` event has come yet.
      await b.send({ type: 'answer', callId, accept: true });
      expect(a.count('matched')).toBe(0);
      expect(b.count('matched')).toBe(0);
      await a.send({ type: 'join' });
      await b.send({ type: 'join' });
      expect(a.count('matched')).toBe(0);
      await a.send({ type: 'call', contactId: B });
      expect(a.count('incoming')).toBe(0);
      await b.send({ type: 'group-invite', contactId: A });
      expect(a.count('group-invited')).toBe(0);
    },
  );

  it('a block whose write fails with a transient error still keeps them apart', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    f.service.block.mockImplementation(async (x: string, y: string) => {
      // The service announces the block, then the write fails (a timeout, a deadlock).
      f.events.blocking.next({ a: x, b: y });
      throw Object.assign(new Error('timeout'), { code: 'P2028' });
    });
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    await a.send({ type: 'block', ref: a.last('matched').ref as string });
    expect(f.service.block).toHaveBeenCalledTimes(2);
    expect(f.participantOf(A).blocked.has(B)).toBe(true);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    expect(a.count('matched')).toBe(1);
    await a.send({ type: 'call', contactId: B });
    expect(b.count('incoming')).toBe(0);
  });

  it('a group invitation made before the announcement cannot be accepted after it', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    const groupId = (b.last('group-invited') as { groupId: string }).groupId;
    f.events.blocking.next({ a: A, b: B });
    await b.send({ type: 'group-answer', groupId, accept: true });
    expect(b.count('group')).toBe(0);
    expect(a.count('group-joined')).toBe(0);
  });

  it('one announced while a socket reads its list reaches that socket', async () => {
    const f = setup();
    await f.signIn(A);
    const list = deferred<string[]>();
    f.service.blockedUserIds.mockImplementationOnce(() => list.promise);
    const b = f.open();
    const signing = b.send({ type: 'auth', ticket: `ticket-${B}` });
    await vi.waitFor(() => expect(f.service.blockedUserIds).toHaveBeenCalledTimes(2));
    f.events.blocking.next({ a: A, b: B });
    list.resolve([]);
    await signing;
    expect(f.participantOf(B).blocked.has(A)).toBe(true);
  });
});

describe('block during a call', () => {
  it.each(DIRECTIONS)(
    'running call: %s ends it; they never meet again',
    async (_n, blocker, blocked) => {
      const f = setup();
      const { a, b } = await f.pair(A, B);
      f.blockedElsewhere(blocker, blocked);
      const [blockerClient, blockedClient] = blocker === A ? [a, b] : [b, a];
      expect(blockedClient.count('partner-left')).toBe(1);
      expect(blockedClient.count('blocked')).toBe(0);
      expect(blockerClient.count('blocked')).toBe(1);
      await a.send({ type: 'join' });
      await b.send({ type: 'join' });
      expect(a.count('matched')).toBe(1);
      expect(b.count('matched')).toBe(1);
    },
  );

  it('a block from the call: ended before the write, told once', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(async (x: string, y: string) => {
      await write.promise;
      f.events.blocked.next({ a: x, b: y, sourceApp: 'VIDEOCHAT' });
    });
    const blocking = a.send({ type: 'block' });
    expect(b.count('partner-left')).toBe(1);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    expect(a.count('matched')).toBe(1);
    write.resolve();
    await blocking;
    expect(a.count('blocked')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
  });
});

/** A group of the first user with the others, who each accepted. */
async function group(users: string[]) {
  const f = setup();
  const clients = [];
  for (const user of users) clients.push(await f.signIn(user));
  const [host, ...guests] = clients as [(typeof clients)[0], ...typeof clients];
  for (const [index, guest] of guests.entries()) {
    await host.send({ type: 'group-invite', contactId: users[index + 1] });
    const { groupId } = guest.last('group-invited') as { groupId: string };
    await guest.send({ type: 'group-answer', groupId, accept: true });
  }
  return { f, clients };
}

describe('block in groups', () => {
  it.each([
    ['A blocks B', A, B],
    ['B blocks A', B, A],
    ['B blocks C', B, C],
  ] as const)('group of three: %s splits them, the third stays', async (_n, blocker, blocked) => {
    const { f, clients } = await group([A, B, C]);
    const byUser = new Map([
      [A, clients[0]!],
      [B, clients[1]!],
      [C, clients[2]!],
    ]);
    f.blockedElsewhere(blocker, blocked);
    const out = byUser.get(blocker)!;
    const stays = byUser.get(blocked)!;
    const third = [...byUser.values()].find((c) => c !== out && c !== stays)!;
    expect(out.count('blocked')).toBe(1);
    expect(stays.count('blocked')).toBe(0);
    // The blocked person and the third hear one member leave: nothing says why.
    expect(stays.count('group-left')).toBe(1);
    expect(third.count('group-left')).toBe(1);
    // The one who left cannot be invited back by the other.
    const invited = out.count('group-invited');
    await stays.send({ type: 'group-invite', contactId: blocker });
    expect(out.count('group-invited')).toBe(invited);
  });

  it.each(DIRECTIONS)('pending invitation: %s ends it', async (_n, blocker, blocked) => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    expect(b.count('group-invited')).toBe(1);
    f.blockedElsewhere(blocker, blocked);
    // Only the blocker hears "blocked"; the other one's invitation just ends.
    const [blockerClient, blockedClient] = blocker === A ? [a, b] : [b, a];
    expect(blockerClient.last('group-invite-ended')).toMatchObject({ reason: 'blocked' });
    expect(blockedClient.last('group-invite-ended')).toMatchObject({
      reason: blocked === B ? 'gone' : 'declined',
    });
  });

  it('an invitation to a group that holds someone who blocked the invited ends', async () => {
    const { f, clients } = await group([A, B]);
    const c = await f.signIn(C);
    await clients[0]!.send({ type: 'group-invite', contactId: C });
    expect(c.count('group-invited')).toBe(1);
    f.blockedElsewhere(B, C);
    expect(c.last('group-invite-ended')).toMatchObject({ reason: 'gone' });
    expect(clients[0]!.last('group-invite-ended')).toMatchObject({ reason: 'declined' });
  });
});

describe('a block that cannot be saved, and what is started meanwhile', () => {
  it('a block write that fails once is tried again and then succeeds', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.service.block.mockRejectedValueOnce(new Error('db down'));
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenCalledTimes(2);
    expect(a.count('blocked')).toBe(1);
    expect(a.count('error')).toBe(0);
    expect(b.count('partner-left')).toBe(1);
  });

  it('a block that cannot be saved: block-failed, no search, same person on the retry', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenCalledTimes(2);
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'block-failed' });
    expect(a.count('blocked')).toBe(0);
    expect(a.count('partner-left')).toBe(0);
    expect(b.count('partner-left')).toBe(1);
    // Kept apart in memory.
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    expect(a.count('matched')).toBe(1);
    f.service.block.mockReset();
    f.service.block.mockResolvedValue(undefined);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenLastCalledWith(A, B, 'nick');
    expect(a.count('blocked')).toBe(1);
  });

  it('a group block that cannot be saved: the person is out, and Block retries the same one', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'group-block', memberId: target.id });
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'block-failed' });
    expect(a.count('blocked')).toBe(0);
    f.service.block.mockReset();
    f.service.block.mockResolvedValue(undefined);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenLastCalledWith(A, B, 'nick');
    expect(a.count('blocked')).toBe(1);
  });

  it('report: stored and blocked is reported', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send({ type: 'report', reason: 'MINOR' });
    expect(a.count('reported')).toBe(1);
    expect(a.count('error')).toBe(0);
  });

  it('report: stored but not blocked never says reported (it promises no new pairing)', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'report', reason: 'MINOR' });
    expect(f.service.report).toHaveBeenCalledTimes(1);
    expect(a.count('reported')).toBe(0);
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-block-failed' });
    expect(b.count('partner-left')).toBe(1);
  });

  it('report: not stored is report-failed, also when the block failed too', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    f.service.report.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'report', reason: 'MINOR' });
    expect(a.count('reported')).toBe(0);
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-failed' });
    f.service.report.mockResolvedValue(undefined);
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'report', reason: 'MINOR' });
    expect(f.service.report).toHaveBeenCalledTimes(2);
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-block-failed' });
  });

  it('a block from someone with a ring open closes it for them first, then blocked', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await a.send({ type: 'leave' });
    await a.send({ type: 'call', contactId: C });
    expect(c.count('incoming')).toBe(1);
    await a.send({ type: 'block' });
    const types = a.types();
    expect(types.indexOf('call-ended')).toBeGreaterThan(-1);
    expect(types.indexOf('call-ended')).toBeLessThan(types.lastIndexOf('blocked'));
    expect(c.last('call-ended')).toMatchObject({ reason: 'offline' });
  });

  it('a person who is blocked on accepting tells the inviter declined, not gone', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    const { groupId } = b.last('group-invited') as { groupId: string };
    f.participantOf(B).blocked.add(A);
    await b.send({ type: 'group-answer', groupId, accept: true });
    expect(a.last('group-invite-ended')).toMatchObject({ reason: 'declined' });
    expect(b.last('group-invite-ended')).toMatchObject({ reason: 'gone' });
  });

  it('Next pressed while the block is written: the new call ends before blocked', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const blocking = a.send({ type: 'block' });
    await a.send({ type: 'next' });
    expect(c.count('matched')).toBe(1);
    write.resolve();
    await blocking;
    expect(a.count('blocked')).toBe(1);
    expect(c.count('partner-left')).toBe(1);
  });
});

describe('sign-in and closed sockets', () => {
  it('a suspension landing while the person signs in closes that socket', async () => {
    const f = setup();
    const access = deferred<{
      allowed: boolean;
      prefs: undefined;
      publicProfile: typeof PROFILE;
    }>();
    f.service.connection.mockImplementationOnce(() => access.promise);
    const a = f.open();
    const signing = a.send({ type: 'auth', ticket: `ticket-${A}` });
    f.service.suspensions.next(A);
    access.resolve({ allowed: true, prefs: undefined, publicProfile: PROFILE });
    await signing;
    expect(a.count('suspended')).toBe(1);
    expect(a.socket.closed).toEqual([4403]);
    expect(a.count('ready')).toBe(0);
  });

  it('a message from a socket that already closed does nothing', async () => {
    const f = setup();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    f.gateway.disconnected(f.connectionOf(a.socket));
    await a.send({ type: 'join' });
    expect(f.waiting()).toBe(0);
    await b.send({ type: 'join' });
    expect(b.count('matched')).toBe(0);
    expect(f.waiting()).toBe(1);
  });

  it('a second auth message while the first is being checked is ignored', async () => {
    const f = setup();
    const access = deferred<{
      allowed: boolean;
      prefs: undefined;
      publicProfile: typeof PROFILE;
    }>();
    f.service.connection.mockImplementationOnce(() => access.promise);
    const a = f.open();
    const first = a.send({ type: 'auth', ticket: `ticket-${A}` });
    const second = a.send({ type: 'auth', ticket: `ticket-${A}` });
    access.resolve({ allowed: true, prefs: undefined, publicProfile: PROFILE });
    await Promise.all([first, second]);
    expect(f.service.redeemTicket).toHaveBeenCalledTimes(1);
    expect(a.count('ready')).toBe(1);
    expect(a.count('error')).toBe(0);
  });
});

/** A block write that waits for the test and then fails (every attempt). */
function failingWrite(f: Fixture) {
  const gate = deferred<void>();
  f.service.block.mockImplementation(async () => {
    await gate.promise;
    throw new Error('db down');
  });
  return gate;
}

function writesWork(f: Fixture) {
  f.service.block.mockReset();
  f.service.block.mockResolvedValue(undefined);
}

const BLOCK_FAILED = { type: 'error', code: 'block-failed' };

describe('after a failed write, Block and Report reach the person it was about', () => {
  it('block: Next during the write pairs someone new; the retry still reaches the first', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const gate = failingWrite(f);
    const blocking = a.send({ type: 'block' });
    await a.send({ type: 'next' });
    expect(c.count('matched')).toBe(1);
    gate.resolve();
    await blocking;
    expect(a.last('error')).toMatchObject(BLOCK_FAILED);
    writesWork(f);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenCalledTimes(1);
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
    expect(a.count('blocked')).toBe(1);
  });

  it('report: Next during the write; the retry reports the first person, never the new one', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const gate = failingWrite(f);
    const reporting = a.send({ type: 'report', reason: 'MINOR' });
    await a.send({ type: 'next' });
    expect(c.count('matched')).toBe(1);
    gate.resolve();
    await reporting;
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-block-failed' });
    await a.send({ type: 'report', reason: 'MINOR' });
    const reported = f.service.report.mock.calls.map(
      (call) => (call as unknown as [{ reportedId: string }])[0].reportedId,
    );
    expect(reported).toEqual([B, B]);
  });

  it('group block: a search during the write; the retry still reaches the member', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    const d = await f.signIn(D);
    await d.send({ type: 'join' });
    const target = f.connectionOf(clients[1]!.socket)!;
    const gate = failingWrite(f);
    const blocking = a.send({ type: 'group-block', memberId: target.id });
    await a.send({ type: 'join' });
    expect(d.count('matched')).toBe(1);
    gate.resolve();
    await blocking;
    expect(a.last('error')).toMatchObject(BLOCK_FAILED);
    writesWork(f);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenCalledTimes(1);
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
  });

  it('group report: a search during the write; the retry reports the member with their lines', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    await clients[1]!.send({ type: 'group-chat', text: 'hola' });
    const d = await f.signIn(D);
    await d.send({ type: 'join' });
    const target = f.connectionOf(clients[1]!.socket)!;
    const gate = failingWrite(f);
    const reporting = a.send({
      type: 'group-report',
      memberId: target.id,
      reason: 'HARASSMENT',
    });
    await a.send({ type: 'join' });
    expect(d.count('matched')).toBe(1);
    gate.resolve();
    await reporting;
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-block-failed' });
    await a.send({ type: 'report', reason: 'HARASSMENT' });
    const calls = f.service.report.mock.calls.map(
      (call) => (call as unknown as [{ reportedId: string; transcript: { text: string }[] }])[0],
    );
    expect(calls.map((call) => call.reportedId)).toEqual([B, B]);
    expect(calls[1]!.transcript.map((line) => line.text)).toEqual(['hola']);
  });

  it('group report with the block failing: the report is still stored, with its lines', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    await clients[1]!.send({ type: 'group-chat', text: 'hola' });
    f.service.block.mockRejectedValue(new Error('db down'));
    const target = f.connectionOf(clients[1]!.socket)!;
    await a.send({ type: 'group-report', memberId: target.id, reason: 'SPAM' });
    expect(f.service.report).toHaveBeenCalledTimes(1);
    expect(a.last('error')).toMatchObject({ type: 'error', code: 'report-block-failed' });
    expect(a.count('reported')).toBe(0);
    writesWork(f);
    await a.send({ type: 'report', reason: 'SPAM' });
    expect(a.count('reported')).toBe(1);
    expect(f.service.report).toHaveBeenCalledTimes(2);
  });
});

describe('a second press while the write is going on', () => {
  it('Block twice: one write, one answer', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const first = a.send({ type: 'block' });
    const second = a.send({ type: 'block' });
    write.resolve();
    await Promise.all([first, second]);
    expect(f.service.block).toHaveBeenCalledTimes(1);
    expect(a.count('blocked')).toBe(1);
  });

  it('a Report while a Block of the same person is being written is not lost', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const blocking = a.send({ type: 'block' });
    const reporting = a.send({ type: 'report', reason: 'SPAM' });
    write.resolve();
    await Promise.all([blocking, reporting]);
    expect(f.service.report).toHaveBeenCalledTimes(1);
  });

  it('a Report of someone else, met meanwhile, is not ignored', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const blocking = a.send({ type: 'block' });
    await a.send({ type: 'next' });
    await a.send({ type: 'report', reason: 'SPAM' });
    write.resolve();
    await blocking;
    const reported = f.service.report.mock.calls.map(
      (call) => (call as unknown as [{ reportedId: string }])[0].reportedId,
    );
    expect(reported).toEqual([C]);
  });
});

describe('what a finished block cleans up, and who is told', () => {
  it('a group started while the block was written is left before blocked', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(async () => {
      await write.promise;
    });
    const blocking = a.send({ type: 'block' });
    await a.send({ type: 'group-invite', contactId: C });
    const { groupId } = c.last('group-invited') as { groupId: string };
    await c.send({ type: 'group-answer', groupId, accept: true });
    write.resolve();
    await blocking;
    expect(a.count('blocked')).toBe(1);
    expect(c.count('group-left')).toBe(1);
  });

  it.each(DIRECTIONS)(
    '%s: both live sockets hold the block both ways',
    async (_n, blocker, blocked) => {
      const f = setup();
      await f.signIn(A);
      await f.signIn(B);
      f.blockedElsewhere(blocker, blocked);
      expect(f.participantOf(blocker).blocked.has(blocked)).toBe(true);
      expect(f.participantOf(blocked).blocked.has(blocker)).toBe(true);
    },
  );

  it('inviting someone busy whom a member blocked says busy, like anyone busy', async () => {
    const { f, clients } = await group([A, B]);
    const c = await f.signIn(C);
    const d = await f.signIn(D);
    await c.send({ type: 'join' });
    await d.send({ type: 'join' });
    f.blockedElsewhere(B, C);
    await clients[0]!.send({ type: 'group-invite', contactId: C });
    expect(clients[0]!.last('group-invite-ended')).toMatchObject({ reason: 'busy' });
  });
});

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('a contact whom a member blocked tells nothing', () => {
  it('the invitation is unanswered: nothing to the inviter or the contact until it times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { f, clients } = await group([A, B]);
      const c = await f.signIn(C);
      f.blockedElsewhere(B, C);
      const host = clients[0]!;
      await host.send({ type: 'group-contacts' });
      const listed = (host.last('group-contacts') as { items: { status: string }[] }).items;
      expect(listed.map((item) => item.status)).toEqual(['in-group', 'free']);
      const before = host.count('group-invite-ended');
      await host.send({ type: 'group-invite', contactId: C });
      expect(host.count('group-invite-ended')).toBe(before);
      expect(c.count('group-invited')).toBe(0);
      // It is shown as invited, like any invitation, and ends as one nobody answered.
      await host.send({ type: 'group-contacts' });
      const after = (
        host.last('group-contacts') as { items: { contactId: string; status: string }[] }
      ).items;
      expect(after.find((item) => item.contactId === C)?.status).toBe('invited');
      vi.advanceTimersByTime(60_000);
      expect(host.last('group-invite-ended')).toMatchObject({ reason: 'timeout' });
      expect(c.count('group-invite-ended')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the hidden invitation cannot be accepted', async () => {
    const { f, clients } = await group([A, B]);
    const c = await f.signIn(C);
    f.blockedElsewhere(B, C);
    await clients[0]!.send({ type: 'group-invite', contactId: C });
    const groupId = (clients[0]!.last('group') as { groupId: string }).groupId;
    await c.send({ type: 'group-answer', groupId, accept: true });
    expect(c.count('group')).toBe(0);
  });

  it('not-contact carries no nickname', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await f.signIn(B);
    f.service.areContacts.mockResolvedValueOnce(false);
    await a.send({ type: 'group-invite', contactId: B });
    expect(a.last('group-invite-ended')).toMatchObject({ reason: 'not-contact', nickname: null });
  });
});

const refOf = (client: { last(type: string): Record<string, unknown> }) =>
  client.last('matched').ref as string;
const reportedIds = (f: Fixture) =>
  f.service.report.mock.calls.map(
    (call) => (call as unknown as [{ reportedId: string }])[0].reportedId,
  );

describe('a call reference names exactly one call', () => {
  it('matched carries a different opaque reference to each side, with no account in it', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    expect(refOf(a)).toMatch(/^[0-9a-f-]{36}$/);
    expect(refOf(a)).not.toBe(refOf(b));
    expect(JSON.stringify([a.sent, b.sent])).not.toContain(A.slice(0, 8));
  });

  it('a report with the reference of the first call reaches that person after a new match', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = refOf(a);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    expect(c.count('matched')).toBe(1);
    await a.send({ type: 'report', reason: 'MINOR', ref: first });
    expect(reportedIds(f)).toEqual([B]);
    expect(a.count('reported')).toBe(1);
  });

  it('a report with the reference of the new call reaches the new person; without one, as before', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    await a.send({ type: 'report', reason: 'SPAM', ref: refOf(a) });
    expect(reportedIds(f)).toEqual([C]);
    const d = await f.signIn(D);
    await d.send({ type: 'join' });
    await a.send({ type: 'next' });
    await a.send({ type: 'report', reason: 'HATE' });
    expect(reportedIds(f)).toEqual([C, D]);
  });

  it('an unknown reference is never answered with someone else', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send({ type: 'report', reason: 'MINOR', ref: uid(99) });
    expect(f.service.report).not.toHaveBeenCalled();
    expect(a.last('error')).toMatchObject({ code: 'target-gone' });
    await a.send({ type: 'block', ref: uid(99) });
    expect(f.service.block).not.toHaveBeenCalled();
    expect(a.last('error')).toMatchObject({ code: 'target-gone' });
  });

  it('a reference of a call that ended lasts 5 minutes and then is gone', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = refOf(a);
    await a.send({ type: 'leave' });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(now + 4 * 60_000);
    await a.send({ type: 'report', reason: 'SPAM', ref: first });
    expect(reportedIds(f)).toEqual([B]);
    clock.mockReturnValue(now + 6 * 60_000);
    await a.send({ type: 'report', reason: 'HATE', ref: first });
    expect(reportedIds(f)).toEqual([B]);
    expect(a.last('error')).toMatchObject({ code: 'target-gone' });
    clock.mockRestore();
  });

  it('only the last 10 calls are remembered', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await a.send({ type: 'join' });
    const refs: string[] = [];
    for (let n = 1; n <= 12; n++) {
      const other = await f.signIn(uid(n));
      await other.send({ type: 'join' });
      refs.push(refOf(a));
      await a.send({ type: 'next' });
    }
    await a.send({ type: 'block', ref: refs[0] });
    expect(a.last('error')).toMatchObject({ code: 'target-gone' });
    await a.send({ type: 'block', ref: refs[11] });
    expect(f.service.block).toHaveBeenLastCalledWith(A, uid(12), 'nick');
  });

  it('the error of a failed write carries the reference of the person a retry reaches', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const gate = failingWrite(f);
    const blocking = a.send({ type: 'block', ref: refOf(a) });
    await a.send({ type: 'next' });
    gate.resolve();
    await blocking;
    const ref = a.last('error').ref as string;
    expect(ref).toMatch(/^[0-9a-f-]{36}$/);
    writesWork(f);
    await a.send({ type: 'block', ref });
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
  });

  it('a like with the reference of the first call reaches that person', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = refOf(a);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    await a.send({ type: 'like', ref: first });
    expect(f.service.like).toHaveBeenCalledWith(A, B);
  });

  it('a Next for a call that already ended does not end the one that began since', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = refOf(a);
    const c = await f.signIn(C);
    await b.send({ type: 'leave' });
    await c.send({ type: 'join' });
    await a.send({ type: 'join' });
    expect(a.count('matched')).toBe(2);
    await a.send({ type: 'next', ref: first });
    expect(a.count('partner-left')).toBe(1);
    expect(c.count('partner-left')).toBe(0);
    await a.send({ type: 'next', ref: refOf(a) });
    expect(c.count('partner-left')).toBe(1);
  });
});

describe('two reports of one person with different reasons', () => {
  it('a MINOR sent while a SPAM about the same person is written is stored; one of someone else too', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const spam = a.send({ type: 'report', reason: 'SPAM' });
    const minor = a.send({ type: 'report', reason: 'MINOR' });
    write.resolve();
    await Promise.all([spam, minor]);
    const reasons = f.service.report.mock.calls.map(
      (call) => (call as unknown as [{ reason: string }])[0].reason,
    );
    expect(reasons.toSorted()).toEqual(['MINOR', 'SPAM']);
  });
});

type Internals = { refs: Map<string, unknown>; former: Map<string, unknown> };
const internals = (f: Fixture, client: { socket: unknown }) =>
  f.connectionOf(client.socket) as unknown as Internals;

const matchedOf = (client: { last(type: string): Record<string, unknown> }) =>
  client.last('matched').ref as string;
const reportedTo = (f: Fixture) =>
  f.service.report.mock.calls.map(
    (call) => (call as unknown as [{ reportedId: string }])[0].reportedId,
  );

describe('what a reference promises', () => {
  it('a report by reference keeps the lines of that call, not the later one', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = matchedOf(a);
    await a.send({ type: 'chat', text: 'one' });
    await b.send({ type: 'chat', text: 'from b' });
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    await a.send({ type: 'next' });
    await a.send({ type: 'chat', text: 'two' });
    await a.send({ type: 'report', reason: 'SPAM', ref: first });
    const sent = (f.service.report.mock.calls[0] as unknown as [unknown])[0] as {
      transcript: { text: string }[];
    };
    expect(sent.transcript.map((line) => line.text)).toEqual(['one', 'from b']);
  });

  it('the other side of a call that ended also loses its reference after 5 minutes', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const theirs = matchedOf(b);
    await a.send({ type: 'leave' });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(now + 6 * 60_000);
    await b.send({ type: 'report', reason: 'SPAM', ref: theirs });
    clock.mockRestore();
    expect(f.service.report).not.toHaveBeenCalled();
    expect(b.last('error')).toMatchObject({ code: 'target-gone' });
  });

  it('a Next for an ended call, with nobody there now, still searches', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = matchedOf(a);
    await b.send({ type: 'leave' });
    await a.send({ type: 'next', ref: first });
    expect(f.waiting()).toBe(1);
  });

  it('a hidden invitation cannot be accepted even if the block between them is gone', async () => {
    const { f, clients } = await group([A, B]);
    const c = await f.signIn(C);
    f.blockedElsewhere(B, C);
    await clients[0]!.send({ type: 'group-invite', contactId: C });
    const groupId = (clients[0]!.last('group') as { groupId: string }).groupId;
    f.participantOf(B).blocked.delete(C);
    f.participantOf(C).blocked.delete(B);
    await c.send({ type: 'group-answer', groupId, accept: true });
    expect(c.count('group')).toBe(0);
  });

  it('a contact who leaves ends the hidden invitation as for any invitation, hearing nothing', async () => {
    const { f, clients } = await group([A, B]);
    const c = await f.signIn(C);
    f.blockedElsewhere(B, C);
    await clients[0]!.send({ type: 'group-invite', contactId: C });
    f.gateway.disconnected(f.connectionOf(c.socket));
    expect(clients[0]!.last('group-invite-ended')).toMatchObject({ reason: 'offline' });
    expect(c.count('group-invite-ended')).toBe(0);
  });

  it('two reports of two people, both being written, are both stored', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = matchedOf(a);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const write = deferred<void>();
    f.service.block.mockImplementationOnce(() => write.promise);
    const slow = a.send({ type: 'report', reason: 'SPAM', ref: first });
    await a.send({ type: 'next' });
    await a.send({ type: 'report', reason: 'SPAM', ref: matchedOf(a) });
    write.resolve();
    await slow;
    expect(reportedTo(f).toSorted()).toEqual([B, C].toSorted());
  });

  it('after a failed write the same reference comes back, and it lasts 5 more minutes', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = matchedOf(a);
    await a.send({ type: 'leave' });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(now + 4.5 * 60_000);
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'block', ref: first });
    expect(a.last('error').ref).toBe(first);
    clock.mockReturnValue(now + 9 * 60_000);
    writesWork(f);
    await a.send({ type: 'block', ref: first });
    clock.mockRestore();
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
    expect(a.count('blocked')).toBe(1);
  });

  it('references of calls that ran out are forgotten when a new one is made', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send({ type: 'leave' });
    expect(internals(f, a).refs.size).toBe(1);
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 6 * 60_000);
    const c = await f.signIn(C);
    await a.send({ type: 'join' });
    await c.send({ type: 'join' });
    clock.mockRestore();
    expect(internals(f, a).refs.size).toBe(1);
  });
});

const setupStale = async () => {
  const f = setup();
  const { a } = await f.pair(A, B);
  const first = a.last('matched').ref as string;
  const c = await f.signIn(C);
  await c.send({ type: 'join' });
  await a.send({ type: 'next' });
  return { f, a, c, first };
};

describe('an answer about a previous person leaves the current call alone', () => {
  it('a report names its call and ends nothing', async () => {
    const { a, c, first } = await setupStale();
    await a.send({ type: 'report', reason: 'MINOR', ref: first });
    expect(a.last('reported')).toMatchObject({ ref: first });
    expect(c.count('partner-left')).toBe(0);
  });

  it('a block names its call and ends nothing', async () => {
    const { a, c, first } = await setupStale();
    await a.send({ type: 'block', ref: first });
    expect(a.last('blocked')).toMatchObject({ ref: first });
    expect(c.count('partner-left')).toBe(0);
  });

  it('a failed write names its call and ends nothing either', async () => {
    const { f, a, c, first } = await setupStale();
    f.service.block.mockRejectedValue(new Error('db down'));
    await a.send({ type: 'block', ref: first });
    expect(a.last('error')).toMatchObject({ code: 'block-failed', ref: first });
    expect(c.count('partner-left')).toBe(0);
  });

  it('a like names its call, and a like to someone blocked is answered the same way', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = a.last('matched').ref as string;
    await a.send({ type: 'like', ref: first });
    expect(a.last('liked')).toMatchObject({ ref: first });
    expect(f.service.like).toHaveBeenCalledTimes(1);
    f.blockedElsewhere(B, A);
    await a.send({ type: 'like', ref: first });
    expect(a.count('liked')).toBe(2);
    expect(a.last('liked')).toMatchObject({ ref: first });
    expect(f.service.like).toHaveBeenCalledTimes(1);
  });
});

describe('a member who left the group can still be reported or blocked for 5 minutes', () => {
  it('reported by member id after they left', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    await clients[1]!.send({ type: 'group-chat', text: 'hola' });
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    await a.send({ type: 'group-report', memberId: target.id, reason: 'MINOR' });
    expect(f.service.report).toHaveBeenCalledTimes(1);
    const sent = (f.service.report.mock.calls[0] as unknown as [unknown])[0] as {
      reportedId: string;
      transcript: { text: string }[];
    };
    expect(sent.reportedId).toBe(B);
    expect(sent.transcript.map((line) => line.text)).toEqual(['hola']);
    expect(a.count('error')).toBe(0);
  });

  it('after the person leaves the group themselves, the others stay reportable', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    await a.send({ type: 'group-leave' });
    await a.send({ type: 'group-block', memberId: target.id });
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
  });

  it('not after 5 minutes', async () => {
    const { f, clients } = await group([A, B, C]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 6 * 60_000);
    await a.send({ type: 'group-report', memberId: target.id, reason: 'MINOR' });
    clock.mockRestore();
    expect(f.service.report).not.toHaveBeenCalled();
    expect(a.last('error')).toMatchObject({ code: 'not-in-group' });
  });
});

const E = '55555555-5555-4555-8555-555555555555';

type Action = 'block' | 'report' | 'group-block' | 'group-report';
type Where =
  | 'nothing'
  | 'waiting'
  | 'ringing'
  | 'another-call'
  | 'another-group'
  | 'stopped'
  | 'incoming-ring'
  | 'incoming-invite';
type Outcome = 'ok' | 'block-failed' | 'report-failed' | 'report-block-failed';

const ACTIONS: Record<Action, Outcome[]> = {
  block: ['ok', 'block-failed'],
  report: ['ok', 'report-failed', 'report-block-failed'],
  'group-block': ['ok', 'block-failed'],
  'group-report': ['ok', 'report-failed', 'report-block-failed'],
};
const WHERE: Where[] = [
  'nothing',
  'waiting',
  'ringing',
  'another-call',
  'another-group',
  'stopped',
  'incoming-ring',
  'incoming-invite',
];

type Answer = { type: string; code?: string; ref?: string; apart?: boolean };

/** Moves `client` (who is in a call or nowhere) to where `where` says, with C available. */
async function moveTo(
  f: Fixture,
  where: Where,
  client: { send(message: object): Promise<void> },
  c: { last(type: string): Record<string, unknown>; send(message: object): Promise<void> },
) {
  if (where === 'waiting' || where === 'another-call') await client.send({ type: 'next' });
  if (where === 'ringing') await client.send({ type: 'call', contactId: C });
  if (where === 'another-group') {
    await client.send({ type: 'group-invite', contactId: C });
    const { groupId } = c.last('group-invited') as { groupId: string };
    await c.send({ type: 'group-answer', groupId, accept: true });
  }
  if (where === 'stopped') await client.send({ type: 'leave' });
  // Somebody calls or invites the person while the answer is on its way.
  if (where === 'incoming-ring') await c.send({ type: 'call', contactId: A });
  if (where === 'incoming-invite') await c.send({ type: 'group-invite', contactId: A });
  void f;
}

describe('the table: an action, where the person is when it is answered, and how it ends', () => {
  const cases = (Object.keys(ACTIONS) as Action[]).flatMap((action) =>
    WHERE.flatMap((where) =>
      ACTIONS[action].flatMap((outcome) =>
        [true, false].map((tracked) => [action, where, outcome, tracked] as const),
      ),
    ),
  );

  /** Where each state leaves the person once the press has taken them out of the call. */
  const PLACE: Record<Where, string> = {
    nothing: 'none',
    waiting: 'queue',
    ringing: 'ring',
    'another-call': 'call',
    'another-group': 'group',
    stopped: 'none',
    'incoming-ring': 'ring',
    'incoming-invite': 'none',
  };

  it.each(cases)(
    '%s answered while %s (%s), reference %s',
    async (action, where, outcome, tracked) => {
      const grouped = action.startsWith('group');
      let f: Fixture;
      let a: Awaited<ReturnType<Fixture['signIn']>>;
      let memberId = '';
      let callRef: string | undefined;
      if (grouped) {
        const made = await group([A, B, E]);
        f = made.f;
        a = made.clients[0]!;
        memberId = f.connectionOf(made.clients[1]!.socket)!.id;
      } else {
        f = setup();
        const pair = await f.pair(A, B);
        a = pair.a;
        callRef = tracked ? (pair.a.last('matched').ref as string) : undefined;
      }
      const c = await f.signIn(C);
      if (where === 'another-call') await c.send({ type: 'join' });

      const gate = deferred<void>();
      const blockFails = outcome === 'block-failed' || outcome === 'report-block-failed';
      f.service.block.mockImplementation(async () => {
        await gate.promise;
        if (blockFails) throw new Error('db down');
      });
      if (outcome === 'report-failed') f.service.report.mockRejectedValue(new Error('db down'));
      const trigger =
        action === 'block'
          ? a.send({ type: 'block', ref: callRef })
          : action === 'report'
            ? a.send({ type: 'report', reason: 'SPAM', ref: callRef })
            : action === 'group-block'
              ? a.send({ type: 'group-block', memberId, ref: tracked ? memberId : undefined })
              : a.send({
                  type: 'group-report',
                  memberId,
                  reason: 'SPAM',
                  ref: tracked ? memberId : undefined,
                });
      await moveTo(f, where, a, c);
      const before = a.sent.length;
      gate.resolve();
      await trigger;

      const answer = a.sent
        .slice(before)
        .find((m) => ['blocked', 'reported', 'error'].includes(m.type)) as unknown as Answer;
      // What the person is told: by reference it names the call and nothing else.
      expect(answer).toMatchObject(
        outcome === 'ok'
          ? { type: action.endsWith('block') ? 'blocked' : 'reported' }
          : { type: 'error', code: outcome },
      );
      expect(tracked ? answer.ref : undefined).toBe(
        tracked ? (grouped ? memberId : callRef) : undefined,
      );
      // Where the server leaves them. Tracked: the press took them out of the call (or group) and
      // the answer moves nobody, so they are where they went meanwhile. Untracked (an older page):
      // the answer ends whatever there is, as it always did.
      expect(f.position(a)).toBe(tracked ? PLACE[where] : 'none');
      // An invitation that is being shown is nobody's to end: it is still there.
      const invites = (f.connectionOf(a.socket) as unknown as { groupInvites: Set<string> })
        .groupInvites.size;
      expect(invites).toBe(where === 'incoming-invite' ? 1 : 0);
      // Who a retry reaches.
      f.service.block.mockReset();
      f.service.block.mockResolvedValue(undefined);
      if (outcome !== 'ok') await a.send({ type: 'block', ref: answer.ref });
      const reached =
        outcome === 'ok' ||
        f.service.block.mock.calls.some((args) => args[0] === A && args[1] === B);
      expect(reached).toBe(true);
    },
  );

  it.each(WHERE)(
    'a reference that is gone, with the person %s: said, nothing else changes',
    async (where) => {
      const f = setup();
      const { a } = await f.pair(A, B);
      const c = await f.signIn(C);
      if (where === 'another-call') await c.send({ type: 'join' });
      await moveTo(f, where === 'nothing' ? 'nothing' : where, a, c);
      const position = f.position(a);
      await a.send({ type: 'report', reason: 'MINOR', ref: uid(77) });
      expect(a.last('error')).toMatchObject({ code: 'target-gone' });
      expect(f.position(a)).toBe(position);
      expect(f.service.report).not.toHaveBeenCalled();
    },
  );

  it('too many presses: rate-limited, nothing else changes', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    for (let n = 0; n < 5; n++) await a.send({ type: 'block', ref: uid(60 + n) });
    await a.send({ type: 'block' });
    expect(a.last('error')).toMatchObject({ code: 'rate-limited' });
    expect(f.service.block).not.toHaveBeenCalled();
    expect(f.position(a)).toBe('call');
  });

  it('a reconnect while it is written: the new connection knows nothing of the old call', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const ref = a.last('matched').ref as string;
    const gate = deferred<void>();
    f.service.block.mockImplementation(async () => {
      await gate.promise;
      throw new Error('db down');
    });
    const trigger = a.send({ type: 'block', ref });
    f.gateway.disconnected(f.connectionOf(a.socket));
    const again = await f.signIn(A);
    gate.resolve();
    await trigger;
    expect(again.count('error')).toBe(0);
    await again.send({ type: 'block', ref });
    expect(again.last('error')).toMatchObject({ code: 'target-gone' });
    expect(f.position(again)).toBe('none');
  });
});

describe('what a group keeps of those who left', () => {
  it('the lines are those of the moment of parting, not of the group as it goes on', async () => {
    const { f, clients } = await group([A, B, E]);
    const a = clients[0]!;
    await clients[1]!.send({ type: 'group-chat', text: 'one' });
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    await a.send({ type: 'group-chat', text: 'after' });
    await a.send({ type: 'group-report', memberId: target.id, reason: 'SPAM' });
    const sent = (f.service.report.mock.calls[0] as unknown as [unknown])[0] as {
      transcript: { text: string }[];
    };
    expect(sent.transcript.map((line) => line.text)).toEqual(['one']);
  });

  it('at most 10 are remembered, and the ones that ran out are forgotten', async () => {
    const f = setup();
    const a = await f.signIn(A);
    // Two members invite in turn: one socket may invite only so often.
    const e = await f.signIn(E);
    await a.send({ type: 'group-invite', contactId: E });
    await e.send({
      type: 'group-answer',
      groupId: (e.last('group-invited') as { groupId: string }).groupId,
      accept: true,
    });
    const join = async (n: number) => {
      const guest = await f.signIn(uid(n));
      await (n % 2 ? a : e).send({ type: 'group-invite', contactId: uid(n) });
      const { groupId } = guest.last('group-invited') as { groupId: string };
      await guest.send({ type: 'group-answer', groupId, accept: true });
      await guest.send({ type: 'group-leave' });
    };
    for (let n = 1; n <= 12; n++) await join(n);
    expect(internals(f, a).former.size).toBe(10);
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 6 * 60_000);
    await join(13);
    clock.mockRestore();
    expect(internals(f, a).former.size).toBe(1);
  });
});

const matchedRef = (client: { last(type: string): Record<string, unknown> }) =>
  client.last('matched').ref as string;

describe('presses by reference: who is told what, and what is refused', () => {
  it('a press about the call going on says nothing of it: the room mirrors it', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    await a.send({ type: 'block', ref: matchedRef(a) });
    expect(a.count('partner-left')).toBe(0);
    expect(b.count('partner-left')).toBe(1);
    expect(f.position(a)).toBe('none');
  });

  it('a press about an earlier call that ends the one going on (the same person again) is told as partner-left', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = matchedRef(a);
    await a.send({ type: 'leave' });
    await b.send({ type: 'leave' });
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 61_000);
    await b.send({ type: 'join' });
    await a.send({ type: 'join' });
    expect(a.count('matched')).toBe(2);
    await a.send({ type: 'block', ref: first });
    clock.mockRestore();
    expect(a.count('partner-left')).toBe(1);
    expect(f.position(a)).toBe('none');
    expect(a.last('blocked')).toMatchObject({ ref: first });
  });

  it('a group press whose reference is not the member id is refused', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[0]!.send({ type: 'group-block', memberId: target.id, ref: uid(5) });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'bad-message' });
    expect(f.service.block).not.toHaveBeenCalled();
  });

  it('a reference already taken by someone else is never pointed at the member', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    internals(f, clients[0]!).refs.set(target.id, { userId: E, call: { lines: [] } });
    await clients[0]!.send({ type: 'group-block', memberId: target.id, ref: target.id });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'target-gone' });
    expect(f.service.block).not.toHaveBeenCalled();
  });

  it('a group press registers its reference: a retry by it reaches the member, with the lines', async () => {
    const { f, clients } = await group([A, B, E]);
    await clients[1]!.send({ type: 'group-chat', text: 'hola' });
    const target = f.connectionOf(clients[1]!.socket)!;
    f.service.block.mockRejectedValue(new Error('db down'));
    await clients[0]!.send({
      type: 'group-report',
      memberId: target.id,
      reason: 'SPAM',
      ref: target.id,
    });
    expect(clients[0]!.last('error')).toMatchObject({
      code: 'report-block-failed',
      ref: target.id,
    });
    writesWork(f);
    await clients[0]!.send({ type: 'report', reason: 'SPAM', ref: target.id });
    const sent = (f.service.report.mock.calls[1] as unknown as [unknown])[0] as {
      reportedId: string;
      transcript: { text: string }[];
    };
    expect(sent.reportedId).toBe(B);
    expect(sent.transcript.map((line) => line.text)).toEqual(['hola']);
  });

  it('Report then Block of the same call, different outcomes: each answers by itself, with the same reference', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const ref = matchedRef(a);
    f.service.report.mockRejectedValueOnce(new Error('db down'));
    await a.send({ type: 'report', reason: 'SPAM', ref });
    await a.send({ type: 'block', ref });
    expect(a.last('error')).toMatchObject({ code: 'report-failed', ref });
    expect(a.last('blocked')).toMatchObject({ ref });
  });

  it('mutual presses: A blocks B while B blocks A', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const gate = deferred<void>();
    f.service.block.mockImplementation(async () => {
      await gate.promise;
    });
    const one = a.send({ type: 'block', ref: matchedRef(a) });
    const two = b.send({ type: 'block', ref: matchedRef(b) });
    gate.resolve();
    await Promise.all([one, two]);
    expect(a.count('blocked')).toBe(1);
    expect(b.count('blocked')).toBe(1);
    expect(f.position(a)).toBe('none');
    expect(f.position(b)).toBe('none');
  });

  it('A reports B while B presses Next: B is paired elsewhere, A is told it was stored', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    await c.send({ type: 'join' });
    const gate = deferred<void>();
    f.service.block.mockImplementationOnce(() => gate.promise);
    const reporting = a.send({ type: 'report', reason: 'SPAM', ref: matchedRef(a) });
    await b.send({ type: 'next' });
    gate.resolve();
    await reporting;
    expect(a.last('reported')).toBeDefined();
    expect(c.count('matched')).toBe(1);
    expect(f.position(a)).toBe('none');
  });
});

describe('the group presses: references, reasons and who is about whom', () => {
  it('a group report whose reference is not the member id is refused', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[0]!.send({
      type: 'group-report',
      memberId: target.id,
      reason: 'SPAM',
      ref: uid(9),
    });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'bad-message' });
    expect(f.service.report).not.toHaveBeenCalled();
  });

  it('two group reports of one member with different reasons are both stored, though the first took the reporter out', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    const gate = deferred<void>();
    f.service.block.mockImplementationOnce(() => gate.promise);
    const first = clients[0]!.send({ type: 'group-report', memberId: target.id, reason: 'SPAM' });
    const second = clients[0]!.send({ type: 'group-report', memberId: target.id, reason: 'MINOR' });
    gate.resolve();
    await Promise.all([first, second]);
    const reasons = f.service.report.mock.calls.map(
      (call) => (call as unknown as [{ reason: string }])[0].reason,
    );
    expect(reasons.toSorted()).toEqual(['MINOR', 'SPAM']);
  });

  it('a press about someone of a group the person has left moves nobody out of the one they are in', async () => {
    const { f, clients } = await group([A, B, E]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    await a.send({ type: 'group-leave' });
    const c = await f.signIn(C);
    await a.send({ type: 'group-invite', contactId: C });
    const { groupId } = c.last('group-invited') as { groupId: string };
    await c.send({ type: 'group-answer', groupId, accept: true });
    expect(f.position(a)).toBe('group');
    await a.send({ type: 'group-block', memberId: target.id, ref: target.id });
    expect(f.service.block).toHaveBeenCalledWith(A, B, 'nick');
    expect(f.position(a)).toBe('group');
    expect(a.last('blocked')).toMatchObject({ ref: target.id });
  });

  it('a member who has just left the group on screen: the person goes out of it too', async () => {
    const { f, clients } = await group([A, B, E]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    await a.send({ type: 'group-block', memberId: target.id, ref: target.id });
    expect(f.position(a)).toBe('none');
  });

  it('rate-limited, target-gone and not-in-group name the press they answer', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    await a.send({ type: 'report', reason: 'MINOR', ref: uid(70) });
    expect(a.last('error')).toMatchObject({ code: 'target-gone', ref: uid(70) });
    await a.send({ type: 'group-block', memberId: uid(71), ref: uid(71) });
    expect(a.last('error')).toMatchObject({ code: 'not-in-group', ref: uid(71) });
    for (let n = 0; n < 5; n++) await a.send({ type: 'block', ref: uid(60 + n) });
    await a.send({ type: 'block', ref: uid(72) });
    expect(a.last('error')).toMatchObject({ code: 'rate-limited', ref: uid(72) });
  });

  it('what is not a press (a chat, a like) is limited without a reference', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    for (let n = 0; n < 5; n++) await a.send({ type: 'like' });
    await a.send({ type: 'like' });
    expect(a.last('error')).toEqual({ type: 'error', code: 'rate-limited' });
  });

  it('ready says that this server names calls by reference', async () => {
    const f = setup();
    const a = await f.signIn(A);
    expect(a.sent[0]).toEqual({ type: 'ready', refs: true });
  });
});

describe('one resolver, and the other ways a press names a person', () => {
  it('a group report that was limited: a minute later the retry by the member id is stored', async () => {
    const { f, clients } = await group([A, B, E]);
    const a = clients[0]!;
    await clients[1]!.send({ type: 'group-chat', text: 'hola' });
    const target = f.connectionOf(clients[1]!.socket)!;
    for (let n = 0; n < 5; n++) {
      await a.send({ type: 'report', reason: 'SPAM', ref: uid(60 + n) });
    }
    await a.send({ type: 'group-report', memberId: target.id, reason: 'MINOR', ref: target.id });
    expect(a.last('error')).toMatchObject({ code: 'rate-limited', ref: target.id });
    expect(f.service.report).not.toHaveBeenCalled();
    // The room says it plainly: out of the group, and the report waits for a retry.
    await a.send({ type: 'group-leave' });
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 61_000);
    await a.send({ type: 'report', reason: 'MINOR', ref: target.id });
    clock.mockRestore();
    expect(f.service.report).toHaveBeenCalledTimes(1);
    const sent = (f.service.report.mock.calls[0] as unknown as [unknown])[0] as {
      reportedId: string;
      reason: string;
      transcript: { text: string }[];
    };
    expect(sent).toMatchObject({ reportedId: B, reason: 'MINOR' });
    expect(sent.transcript.map((line) => line.text)).toEqual(['hola']);
  });

  it('a reference nobody knows still gets no one, in either memory', async () => {
    const { f, clients } = await group([A, B, E]);
    await clients[0]!.send({ type: 'report', reason: 'MINOR', ref: uid(88) });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'target-gone', ref: uid(88) });
    expect(f.service.report).not.toHaveBeenCalled();
  });

  it('a press about an earlier call that ends a group they share: the blocker is told blocked', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = a.last('matched').ref as string;
    await a.send({ type: 'group-invite', contactId: B });
    const { groupId } = b.last('group-invited') as { groupId: string };
    await b.send({ type: 'group-answer', groupId, accept: true });
    expect(f.position(a)).toBe('group');
    await a.send({ type: 'block', ref: first });
    expect(
      a.sent.filter((m) => m.type === 'blocked').map((m) => (m as { ref?: string }).ref),
    ).toEqual([undefined, first]);
    expect(f.position(a)).toBe('none');
  });

  it('a report about an earlier call that ends the one going on is told as partner-left too', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = a.last('matched').ref as string;
    await a.send({ type: 'leave' });
    await b.send({ type: 'leave' });
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 61_000);
    await b.send({ type: 'join' });
    await a.send({ type: 'join' });
    await a.send({ type: 'report', reason: 'SPAM', ref: first });
    clock.mockRestore();
    expect(a.count('partner-left')).toBe(1);
  });

  it('a group report about someone of a group left earlier moves nobody out of the one they are in', async () => {
    const { f, clients } = await group([A, B, E]);
    const a = clients[0]!;
    const target = f.connectionOf(clients[1]!.socket)!;
    await a.send({ type: 'group-leave' });
    const c = await f.signIn(C);
    await a.send({ type: 'group-invite', contactId: C });
    const { groupId } = c.last('group-invited') as { groupId: string };
    await c.send({ type: 'group-answer', groupId, accept: true });
    await a.send({ type: 'group-report', memberId: target.id, reason: 'SPAM', ref: target.id });
    expect(f.service.report).toHaveBeenCalledTimes(1);
    expect(f.position(a)).toBe('group');
  });

  it('a group block about a member who just left the group on screen takes the person out before it waits', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    const gate = deferred<void>();
    f.service.block.mockImplementationOnce(() => gate.promise);
    const blocking = clients[0]!.send({ type: 'group-block', memberId: target.id, ref: target.id });
    expect(f.position(clients[0]!)).toBe('none');
    gate.resolve();
    await blocking;
  });

  it('not-in-group and target-gone of a group report name its reference', async () => {
    const { clients } = await group([A, B, E]);
    await clients[0]!.send({
      type: 'group-report',
      memberId: uid(61),
      reason: 'SPAM',
      ref: uid(61),
    });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'not-in-group', ref: uid(61) });
  });

  it('a taken reference named by a press says target-gone with it', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    internals(f, clients[0]!).refs.set(target.id, { userId: E, call: { lines: [] } });
    await clients[0]!.send({ type: 'group-block', memberId: target.id, ref: target.id });
    expect(clients[0]!.last('error')).toMatchObject({ code: 'target-gone', ref: target.id });
  });
});

describe('the limits of presses, and the order of what a press does first', () => {
  it('likes, blocks and reports each have their own limit of 5 a minute', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    for (let n = 0; n < 6; n++) await a.send({ type: 'like' });
    expect(a.last('error')).toEqual({ type: 'error', code: 'rate-limited' });
    await a.send({ type: 'report', reason: 'MINOR', ref: a.last('matched').ref as string });
    expect(f.service.report).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 5; n++) await a.send({ type: 'report', reason: 'SPAM', ref: uid(50 + n) });
    await a.send({ type: 'block', ref: uid(55) });
    expect(a.last('error')).toMatchObject({ code: 'target-gone', ref: uid(55) });
  });

  it('a pair is not matched while a block of them is being written', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const gate = deferred<void>();
    f.service.block.mockImplementationOnce(() => gate.promise);
    const blocking = a.send({ type: 'block', ref: a.last('matched').ref as string });
    // Past the cooldown after a call, so that only the block keeps them apart.
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(Date.now() + 61_000);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    clock.mockRestore();
    expect(a.count('matched')).toBe(1);
    expect(b.count('matched')).toBe(1);
    gate.resolve();
    await blocking;
  });

  it('a group report takes the reporter out before it waits for anything', async () => {
    const { f, clients } = await group([A, B, E]);
    const target = f.connectionOf(clients[1]!.socket)!;
    await clients[1]!.send({ type: 'group-leave' });
    const gate = deferred<void>();
    f.service.block.mockImplementationOnce(() => gate.promise);
    const reporting = clients[0]!.send({
      type: 'group-report',
      memberId: target.id,
      reason: 'SPAM',
      ref: target.id,
    });
    expect(f.position(clients[0]!)).toBe('none');
    gate.resolve();
    await reporting;
  });
});

/** Everyone shows the nickname `name-<last digit of the id>` in the call. */
function named(f: Fixture) {
  f.service.connection.mockImplementation(async (userId?: string) => ({
    allowed: true,
    prefs: undefined,
    publicProfile: { ...PROFILE, nickname: `name-${String(userId).slice(0, 1)}` },
  }));
}

describe('the name the blocker saw is the one the list of blocks keeps', () => {
  it('a block from a call passes the partner nickname shown in it, also after the call ended', async () => {
    const f = setup();
    named(f);
    const { a } = await f.pair(A, B);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenLastCalledWith(A, B, 'name-2');
  });

  it('a hidden name is passed as null: the list takes the current one, as before', async () => {
    const f = setup();
    f.service.connection.mockResolvedValue({
      allowed: true,
      prefs: undefined,
      publicProfile: { ...PROFILE, nickname: null },
    });
    const { a } = await f.pair(A, B);
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenLastCalledWith(A, B, null);
  });
});

describe('a block whose person is gone', () => {
  it('is neither retried nor logged as an error, and the two stay apart', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const logger = (f.gateway as unknown as { logger: { error: (m: string) => void } }).logger;
    const logged = vi.spyOn(logger, 'error');
    f.service.block.mockRejectedValue(new NotFoundException('Member not found'));
    await a.send({ type: 'block' });
    expect(f.service.block).toHaveBeenCalledTimes(1);
    expect(logged).not.toHaveBeenCalled();
    expect(a.count('error')).toBe(0);
    expect(a.count('blocked')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
  });
});

/** A fixture where the first socket connects from Spain, the second from France, the third from Germany. */
function abroad() {
  const f = setup();
  f.countries['10.0.0.1'] = 'ES';
  f.countries['10.0.0.2'] = 'FR';
  f.countries['10.0.0.3'] = 'DE';
  return f;
}

describe('the country of connection', () => {
  it('matched carries the partner connection country, not the profile one', async () => {
    const f = abroad();
    // A's profile says Italy and B's says nothing: the connection decides, for both.
    f.service.connection.mockImplementation(async (userId?: string) => ({
      allowed: true,
      prefs: undefined,
      publicProfile: { ...PROFILE, country: userId === A ? 'IT' : null },
    }));
    const { a, b } = await f.pair(A, B);
    expect(a.last('matched')).toMatchObject({ partner: { connectedCountry: 'FR', country: null } });
    expect(b.last('matched')).toMatchObject({ partner: { connectedCountry: 'ES', country: 'IT' } });
  });

  it('is null when the address has no known country', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    expect(a.last('matched')).toMatchObject({ partner: { connectedCountry: null } });
    expect(b.last('matched')).toMatchObject({ partner: { connectedCountry: null } });
  });

  it('calling, incoming and group invitations carry it too', async () => {
    const f = abroad();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'call', contactId: B });
    // The caller learns nothing while it rings (ring and cancel must not locate anyone)...
    expect(a.last('calling')).toMatchObject({ partner: { connectedCountry: null } });
    expect(b.last('incoming')).toMatchObject({ partner: { connectedCountry: 'ES' } });
    // ...and gets it with `matched` once the call connects.
    const callId = (b.last('incoming') as { callId: string }).callId;
    await b.send({ type: 'answer', callId, accept: true });
    expect(a.last('matched')).toMatchObject({ partner: { connectedCountry: 'FR' } });
    const c = await f.signIn(C);
    const d = await f.signIn(D);
    await c.send({ type: 'group-invite', contactId: D });
    expect(d.last('group-invited')).toMatchObject({ from: { connectedCountry: 'DE' } });
  });

  it('group members carry it', async () => {
    const f = abroad();
    const a = await f.signIn(A);
    const b = await f.signIn(B);
    await a.send({ type: 'group-invite', contactId: B });
    const groupId = (b.last('group-invited') as { groupId: string }).groupId;
    await b.send({ type: 'group-answer', groupId, accept: true });
    expect(a.last('group-joined')).toMatchObject({
      member: { profile: { connectedCountry: 'FR' } },
    });
    expect(b.last('group')).toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({ profile: expect.objectContaining({ connectedCountry: 'ES' }) }),
      ]),
    });
  });

  it('is never written, logged or reported anywhere', async () => {
    const f = abroad();
    const logged: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const { a, b } = await f.pair(A, B);
    await a.send({ type: 'chat', text: 'hello' });
    await a.send({ type: 'report', reason: 'HARASSMENT' });
    await b.send({ type: 'block' });
    const writes = [
      f.service.report.mock.calls,
      f.service.block.mock.calls,
      f.service.like.mock.calls,
      f.statistics.logCall.mock.calls,
      f.statistics.countCall.mock.calls,
      f.statistics.markActive.mock.calls,
      logged,
    ];
    expect(f.service.report).toHaveBeenCalled();
    expect(JSON.stringify(writes)).not.toMatch(/\b(ES|FR|DE)\b|10\.0\.0\./);
    vi.restoreAllMocks();
  });
});
