import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdultEvents } from '../adult/adult-events.js';
import { VideochatGateway } from './videochat.gateway.js';
import type { ClientMessage, ServerMessage } from './videochat.schemas.js';
import { openResume, resumeKey, sealResume, type ResumeClaim } from './videochat-resume.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const SECRET = 'unit-test-secret-unit-test-secret-1234';

const PROFILE = {
  nickname: 'nick' as string | null,
  gender: null,
  country: null,
  language: null,
  interests: [],
  verified: false,
};

type Gateway = {
  connected(socket: unknown, request: unknown): void;
  connections: Map<string, { id: string; socket: unknown; detached?: unknown }>;
  received(connection: unknown, raw: Buffer, isBinary: boolean): Promise<void>;
  byUser: Map<string, unknown>;
  ghosts: Map<string, unknown>;
  matchmaker: { partnerOf(id: string): { userId: string } | undefined; callCount: number };
  onModuleDestroy(): void;
  onApplicationBootstrap(): void;
};

type Client = ReturnType<Fixture['open']>;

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
    contacts: vi.fn(async () => ({ items: [] })),
    report: vi.fn(async (_report: unknown) => undefined),
    block: vi.fn(async (a: string, b: string) => {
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
      { enabled: false } as never,
      { markActive: vi.fn(), logCall: vi.fn(), countCall: vi.fn() } as never,
      this.events,
    );
    this.gateway = gateway as unknown as Gateway;
    this.gateway.onApplicationBootstrap();
  }

  /** A socket that is open but not yet signed in; `drop()` is the network closing it. */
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
      connection,
      send: (message: ClientMessage | Record<string, unknown>) =>
        this.gateway.received(connection, Buffer.from(JSON.stringify(message)), false),
      /** The network closes the socket. */
      drop: () => {
        socket.readyState = 3;
        handlers.close?.();
      },
      count: (type: string) => sent.filter((message) => message.type === type).length,
      last: (type: string) =>
        sent.findLast((message) => message.type === type) as Record<string, unknown>,
      types: () => sent.map((message) => message.type),
    };
  }

  async signIn(userId: string) {
    const client = this.open();
    await client.send({ type: 'auth', ticket: `ticket-${userId}` });
    if (client.count('ready') !== 1) throw new Error('not ready');
    return client;
  }

  async pair(userA: string, userB: string) {
    const a = await this.signIn(userA);
    const b = await this.signIn(userB);
    await a.send({ type: 'join' });
    await b.send({ type: 'join' });
    if (a.count('matched') !== 1 || b.count('matched') !== 1) throw new Error('not paired');
    return { a, b };
  }

  /** Two people in a group (A invites B, B accepts). */
  async group(userA: string, userB: string) {
    const a = await this.signIn(userA);
    const b = await this.signIn(userB);
    await a.send({ type: 'group-invite', contactId: userB });
    const groupId = (b.last('group-invited') as { groupId: string }).groupId;
    await b.send({ type: 'group-answer', groupId, accept: true });
    return { a, b, groupId };
  }
}

let fixture: Fixture | undefined;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  fixture?.gateway.onModuleDestroy();
  fixture = undefined;
  vi.useRealTimers();
});
function setup() {
  fixture = new Fixture();
  return fixture;
}

/** The token of a `matched` or `group` message. */
function tokenOf(client: Client): string {
  const message = client.sent.findLast(
    (m) => m.type === 'matched' || m.type === 'group' || m.type === 'resumed',
  ) as {
    resume?: string;
  };
  return message.resume as string;
}

/** Well past the first 30 seconds of the process: the window in which a restart is restored. */
function afterBoot() {
  vi.setSystemTime(Date.now() + 31_000);
}

const KEY = resumeKey(SECRET);
const CLAIM: ResumeClaim = {
  c: 'call-1',
  m: A,
  p: B,
  i: true,
  g: false,
  e: Date.now() + 600_000,
  n: 'nonce',
};

describe('resume token', () => {
  it('opens to what was sealed, and the key comes from the access secret', () => {
    const claim = { ...CLAIM, e: Date.now() + 600_000 };
    expect(openResume(KEY, sealResume(KEY, claim))).toEqual(claim);
    // Nothing in the token reads as plain text.
    expect(sealResume(KEY, claim)).not.toContain(A);
  });

  it('refuses a token past its expiry', () => {
    const token = sealResume(KEY, { ...CLAIM, e: Date.now() + 1_000 });
    expect(openResume(KEY, token, Date.now() + 500)).not.toBeNull();
    expect(openResume(KEY, token, Date.now() + 1_000)).toBeNull();
  });

  it('refuses a token that was changed by one character', () => {
    const token = sealResume(KEY, { ...CLAIM, e: Date.now() + 60_000 });
    const middle = Math.floor(token.length / 2);
    const flipped =
      token.slice(0, middle) + (token[middle] === 'A' ? 'B' : 'A') + token.slice(middle + 1);
    expect(openResume(KEY, flipped)).toBeNull();
  });

  it('refuses garbage, a short string and a token of another key', () => {
    expect(openResume(KEY, 'not a token')).toBeNull();
    expect(openResume(KEY, '')).toBeNull();
    expect(openResume(KEY, 'AAAA')).toBeNull();
    const other = resumeKey('another-secret-another-secret-123456');
    expect(openResume(KEY, sealResume(other, { ...CLAIM, e: Date.now() + 60_000 }))).toBeNull();
  });

  it('gives each token a different ciphertext (random IV)', () => {
    const claim = { ...CLAIM, e: Date.now() + 60_000 };
    expect(sealResume(KEY, claim)).not.toBe(sealResume(KEY, claim));
  });
});

describe('a call keeps going when a socket closes', () => {
  it('matched carries a token for the account, with who made the offer', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const claimA = openResume(KEY, tokenOf(a)) as ResumeClaim;
    const claimB = openResume(KEY, tokenOf(b)) as ResumeClaim;
    expect(claimA).toMatchObject({ m: A, p: B, g: false });
    expect(claimB).toMatchObject({ m: B, p: A, g: false });
    expect(claimA.c).toBe(claimB.c);
    // The newcomer (B joined second) makes the offer, and only that side restarts ICE.
    expect([claimA.i, claimB.i]).toEqual([false, true]);
    expect(claimA.e - Date.now()).toBe(600_000);
  });

  it('keeps the pair for 30 seconds and tells the partner, who is not told it left', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    a.drop();
    expect(b.count('partner-reconnecting')).toBe(1);
    expect(b.count('partner-left')).toBe(0);
    expect(f.gateway.matchmaker.partnerOf((b.connection as { id: string }).id)).toBeDefined();
    expect(f.gateway.byUser.has(A)).toBe(false);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(b.count('partner-left')).toBe(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(b.count('partner-left')).toBe(1);
    expect(f.gateway.matchmaker.callCount).toBe(0);
    expect(f.gateway.ghosts.size).toBe(0);
  });

  it('takes the call back on a new socket: same reference, new token, partner told', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const ref = (a.last('matched') as { ref: string }).ref;
    const oldToken = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token: oldToken });
    const resumed = a2.last('resumed') as { ref: string; resume: string };
    expect(resumed.ref).toBe(ref);
    expect(resumed.resume).not.toBe(oldToken);
    expect(b.count('partner-back')).toBe(1);
    expect(f.gateway.ghosts.size).toBe(0);
    // Negotiation reaches the new socket, and nothing ended.
    const data = { candidate: { candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ relay' } };
    await b.send({ type: 'signal', data });
    expect(a2.count('signal')).toBe(1);
    // The non-initiator asks for an ICE restart: relayed as is, nothing else.
    await b.send({ type: 'signal', data: { iceRestartRequest: true } });
    expect(a2.last('signal')).toEqual({ type: 'signal', data: { iceRestartRequest: true } });
    await b.send({ type: 'signal', data: { iceRestartRequest: false } });
    expect(a2.count('signal')).toBe(2);
    await a2.send({ type: 'chat', text: 'hello again' });
    expect(b.last('chat')).toMatchObject({ text: 'hello again' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(b.count('partner-left')).toBe(0);
  });

  it('report and block by reference work again after resuming', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const ref = (a.last('matched') as { ref: string }).ref;
    const token = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    await a2.send({ type: 'report', ref, reason: 'SPAM' });
    expect(f.service.report).toHaveBeenCalledWith(
      expect.objectContaining({ reporterId: A, reportedId: B }),
    );
    expect(a2.count('error')).toBe(0);
    void b;
  });

  it('a token of another account is refused and the kept call stays for its owner', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    const c = await f.signIn(C);
    await c.send({ type: 'resume', token });
    expect(c.count('resume-gone')).toBe(1);
    expect(c.count('resumed')).toBe(0);
    expect(f.gateway.ghosts.has(A)).toBe(true);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
    void b;
  });

  it('a token works once per detach: the used one is refused at the next detach', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const first = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token: first });
    const second = (a2.last('resumed') as { resume: string }).resume;
    a2.drop();
    const a3 = await f.signIn(A);
    // Replaying the token already used: refused, and the call is still kept for the new one.
    await a3.send({ type: 'resume', token: first });
    expect(a3.count('resume-gone')).toBe(1);
    expect(f.gateway.ghosts.has(A)).toBe(true);
    await a3.send({ type: 'resume', token: second });
    expect(a3.count('resumed')).toBe(1);
    void b;
  });

  it('a late resume, after the 30 seconds, is gone', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(b.count('partner-left')).toBe(1);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resume-gone')).toBe(1);
    expect(a2.count('resumed')).toBe(0);
  });

  it('a token that is not a token is gone', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token: 'x'.repeat(40) });
    expect(a2.count('resume-gone')).toBe(1);
    expect(f.gateway.ghosts.has(A)).toBe(true);
  });

  it('Next from the partner while detached ends the call normally', async () => {
    const f = setup();
    afterBoot();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    await b.send({ type: 'next' });
    expect(f.gateway.ghosts.size).toBe(0);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resume-gone')).toBe(1);
  });

  it('Stop or a new search by the returning person ends the kept call normally', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'join' });
    expect(b.count('partner-left')).toBe(1);
    expect(f.gateway.ghosts.size).toBe(0);
  });

  it('a block while detached ends the call when the person returns', async () => {
    const f = setup();
    afterBoot();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    await b.send({ type: 'block' });
    // B's block ended the call at once, as it always did.
    expect(f.gateway.matchmaker.callCount).toBe(0);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resume-gone')).toBe(1);
  });

  it('a block made elsewhere while detached is checked again on return', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    // The block reaches the kept side (its set) but the pair is not touched by a stranger's event.
    f.service.blockedUserIds.mockResolvedValueOnce([B]);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resume-gone')).toBe(1);
    expect(b.count('partner-left')).toBe(1);
  });

  it('a suspension while detached ends the call and the return finds nothing', async () => {
    const f = setup();
    afterBoot();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    f.service.suspensions.next(A);
    expect(b.count('partner-left')).toBe(1);
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resume-gone')).toBe(1);
  });

  it('a second socket of the account (4409) keeps the call instead of hanging up', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const token = tokenOf(a);
    const a2 = await f.signIn(A);
    expect(a.socket.closed.map(([code]) => code)).toContain(4409);
    expect(b.count('partner-left')).toBe(0);
    expect(b.count('partner-reconnecting')).toBe(1);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
    expect(b.count('partner-back')).toBe(1);
  });

  it('accepting a ring on a new socket ends the old kept call at once', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    a.drop();
    const a2 = await f.signIn(A);
    await c.send({ type: 'call', contactId: A });
    const callId = (a2.last('incoming') as { callId: string }).callId;
    expect(b.count('partner-left')).toBe(0);
    await a2.send({ type: 'answer', callId, accept: true });
    expect(b.count('partner-left')).toBe(1);
    expect(f.gateway.ghosts.size).toBe(0);
  });

  it('accepting a group invitation on a new socket ends the old kept call at once', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    a.drop();
    const a2 = await f.signIn(A);
    await c.send({ type: 'group-invite', contactId: A });
    const groupId = (a2.last('group-invited') as { groupId: string }).groupId;
    await a2.send({ type: 'group-answer', groupId, accept: true });
    expect(b.count('partner-left')).toBe(1);
    expect(f.gateway.ghosts.size).toBe(0);
  });

  it('declining a ring on a new socket keeps the old kept call', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    const token = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await c.send({ type: 'call', contactId: A });
    const callId = (a2.last('incoming') as { callId: string }).callId;
    await a2.send({ type: 'answer', callId, accept: false });
    // An answer to a ring that does not exist keeps it too, accepted or not.
    await a2.send({ type: 'answer', callId: 'no-such-ring', accept: true });
    expect(b.count('partner-left')).toBe(0);
    expect(f.gateway.ghosts.size).toBe(1);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
  });

  it('declining a group invitation on a new socket keeps the old kept call', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    const token = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await c.send({ type: 'group-invite', contactId: A });
    const groupId = (a2.last('group-invited') as { groupId: string }).groupId;
    await a2.send({ type: 'group-answer', groupId, accept: false });
    await a2.send({ type: 'group-answer', groupId: 'no-such-group', accept: true });
    expect(b.count('partner-left')).toBe(0);
    expect(f.gateway.ghosts.size).toBe(1);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
  });

  it('both sides dropping come back one after the other', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const tokenA = tokenOf(a);
    const tokenB = tokenOf(b);
    a.drop();
    b.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token: tokenA });
    expect(a2.count('resumed')).toBe(1);
    expect(a2.count('partner-reconnecting')).toBe(1);
    // The partner is still away: said inside `resumed`, which comes before the other message.
    expect(a2.last('resumed').partnerAway).toBe(true);
    const b2 = await f.signIn(B);
    await b2.send({ type: 'resume', token: tokenB });
    expect(b2.count('resumed')).toBe(1);
    expect(b2.last('resumed').partnerAway).toBeUndefined();
    expect(a2.count('partner-back')).toBe(1);
    expect(a2.types().filter((t) => t === 'resumed' || t.startsWith('partner-'))).toEqual([
      'resumed',
      'partner-reconnecting',
      'partner-back',
    ]);
    expect(f.gateway.matchmaker.callCount).toBe(1);
  });

  it('a new token is sent every 5 minutes while the call lasts', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const first = tokenOf(a);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 100);
    const renewed = a.last('resume-token') as { token: string };
    expect(renewed.token).not.toBe(first);
    // Either one resumes (the client may have missed the new one).
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token: first });
    expect(a2.count('resumed')).toBe(1);
  });

  it('sends fresh ICE credentials every 4 hours, relay only, and stops when the socket closes', async () => {
    const f = setup();
    const a = await f.signIn(A);
    expect(a.count('ice')).toBe(0);
    await vi.advanceTimersByTimeAsync(4 * 3600_000 + 100);
    expect(a.last('ice')).toEqual({
      type: 'ice',
      iceServers: [{ urls: ['turn:turn.test:3478'], username: 'u', credential: 'c' }],
      iceTransportPolicy: 'relay',
      expiresAt: 123,
    });
    await vi.advanceTimersByTimeAsync(4 * 3600_000);
    expect(a.count('ice')).toBe(2);
    a.drop();
    await vi.advanceTimersByTimeAsync(8 * 3600_000);
    expect(a.count('ice')).toBe(2);
  });

  it('sends the ICE credentials right after a resume', async () => {
    const f = setup();
    const { a } = await f.pair(A, B);
    const token = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
    expect(a2.count('ice')).toBe(1);
  });

  it('sends the ICE credentials right after a group resume too', async () => {
    const f = setup();
    const { a } = await f.group(A, B);
    const token = tokenOf(a);
    a.drop();
    const a2 = await f.signIn(A);
    await a2.send({ type: 'resume', token });
    expect(a2.count('resumed')).toBe(1);
    expect(a2.count('ice')).toBe(1);
  });

  it('stops renewing tokens when the call ends', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    await b.send({ type: 'leave' });
    const before = a.count('resume-token');
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(a.count('resume-token')).toBe(before);
  });

  it('a searching or ringing person is not kept: closing is as before', async () => {
    const f = setup();
    const a = await f.signIn(A);
    await a.send({ type: 'join' });
    a.drop();
    expect(f.gateway.ghosts.size).toBe(0);
    expect(f.gateway.byUser.has(A)).toBe(false);
  });

  it('a server close (suspension, limit) is never kept', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.service.suspensions.next(A);
    expect(f.gateway.ghosts.size).toBe(0);
    expect(b.count('partner-left')).toBe(1);
    void a;
  });
});

function freshToken(m: string, p: string, i: boolean): string {
  return sealResume(KEY, { ...CLAIM, c: 'call-x', m, p, i, e: Date.now() + 600_000 });
}

async function restarted() {
  const old = setup();
  const { a, b } = await old.pair(A, B);
  const tokens = [tokenOf(a), tokenOf(b)] as const;
  old.gateway.onModuleDestroy();
  fixture = undefined;
  vi.setSystemTime(Date.now() + 8_000);
  return { f: setup(), tokens };
}

describe('after the API restarted', () => {
  it('pairs two people who both come back within 30 seconds of boot', async () => {
    const { f, tokens } = await restarted();
    const a = await f.signIn(A);
    await a.send({ type: 'resume', token: tokens[0] });
    expect(a.count('partner-reconnecting')).toBe(1);
    expect(a.count('resumed')).toBe(0);
    await vi.advanceTimersByTimeAsync(9_000);
    const b = await f.signIn(B);
    await b.send({ type: 'resume', token: tokens[1] });
    expect(a.count('resumed')).toBe(1);
    expect(b.count('resumed')).toBe(1);
    // The first one back heard `partner-reconnecting`, and now hears the partner is back.
    expect(a.types().filter((t) => t.startsWith('partner-'))).toEqual([
      'partner-reconnecting',
      'partner-back',
    ]);
    expect(b.count('partner-back')).toBe(0);
    expect(f.gateway.matchmaker.callCount).toBe(1);
    // The refs are new ones of the new server, and negotiation flows.
    const data = { candidate: { candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ relay' } };
    await b.send({ type: 'signal', data });
    expect(a.count('signal')).toBe(1);
  });

  it('tells the one who came back that the partner left when the other never does', async () => {
    const { f, tokens } = await restarted();
    const a = await f.signIn(A);
    await a.send({ type: 'resume', token: tokens[0] });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(a.count('partner-left')).toBe(1);
    const b = await f.signIn(B);
    await b.send({ type: 'resume', token: tokens[1] });
    // The 30 seconds of the boot are over: the late one finds nothing.
    expect(b.count('resume-gone')).toBe(1);
    expect(b.count('resumed')).toBe(0);
  });

  it('refuses a token issued after the boot: that call was not alive at the restart', async () => {
    const { f } = await restarted();
    const a = await f.signIn(A);
    await a.send({ type: 'resume', token: freshToken(A, B, true) });
    expect(a.count('resume-gone')).toBe(1);
    expect(a.count('partner-reconnecting')).toBe(0);
  });

  it('refuses a return after the first 30 seconds of the process', async () => {
    const { f, tokens } = await restarted();
    await vi.advanceTimersByTimeAsync(31_000);
    const a = await f.signIn(A);
    await a.send({ type: 'resume', token: tokens[0] });
    expect(a.count('resume-gone')).toBe(1);
  });

  it('checks blocks again: a pair that blocked each other meanwhile is not restored', async () => {
    const { f, tokens } = await restarted();
    f.service.blockedUserIds.mockImplementation(async (userId: string) =>
      userId === B ? [A] : [],
    );
    const a = await f.signIn(A);
    await a.send({ type: 'resume', token: tokens[0] });
    const b = await f.signIn(B);
    await b.send({ type: 'resume', token: tokens[1] });
    expect(b.count('resume-gone')).toBe(1);
    expect(a.count('partner-left')).toBe(1);
    expect(f.gateway.matchmaker.callCount).toBe(0);
  });

  it('a person who is no longer allowed never gets as far as resuming', async () => {
    const { f } = await restarted();
    f.service.connection.mockResolvedValueOnce({
      allowed: false,
      prefs: undefined,
      publicProfile: PROFILE,
    });
    const client = f.open();
    await client.send({ type: 'auth', ticket: `ticket-${A}` });
    expect(client.count('ready')).toBe(0);
    expect(client.socket.closed.map(([code]) => code)).toContain(4401);
  });
});

describe('a group call keeps its members', () => {
  it('the group message carries a token, the others hear reconnecting then back', async () => {
    const f = setup();
    const { a, b } = await f.group(A, B);
    const token = tokenOf(b);
    expect(openResume(KEY, token)).toMatchObject({ m: B, g: true });
    const memberId = (b.last('group') as { self: string }).self;
    b.drop();
    expect(a.last('group-reconnecting')).toMatchObject({ memberId });
    expect(a.count('group-left')).toBe(0);
    const b2 = await f.signIn(B);
    await b2.send({ type: 'resume', token });
    expect(b2.count('resumed')).toBe(1);
    expect(a.last('group-back')).toMatchObject({ memberId });
    // The member id is the same, so negotiation addressed to it reaches the new socket.
    const data = { candidate: { candidate: 'candidate:1 1 udp 1 1.1.1.1 1 typ relay' } };
    await a.send({ type: 'group-signal', to: memberId, data });
    expect(b2.count('group-signal')).toBe(1);
  });

  it('a member not back in 30 seconds leaves the group as before', async () => {
    const f = setup();
    const { a, b } = await f.group(A, B);
    const memberId = (b.last('group') as { self: string }).self;
    b.drop();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(a.last('group-left')).toMatchObject({ memberId });
  });
});

describe('a deploy', () => {
  it('closes every open socket with 1012 Service restart (not a kept one, already closed)', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const c = await f.signIn(C);
    a.drop();
    f.gateway.onModuleDestroy();
    for (const client of [b, c]) {
      expect(client.socket.closed).toEqual([[1012, 'Service restart']]);
    }
    expect(a.socket.closed).toEqual([]);
  });

  it('terminates a socket that never answers the close, after about 5 seconds', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    const done = f.gateway.onModuleDestroy() as unknown as Promise<void>;
    // `a` answers the handshake; `b` never does.
    a.drop();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(b.socket.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(b.socket.terminate).toHaveBeenCalledTimes(1);
    expect(a.socket.terminate).not.toHaveBeenCalled();
  });

  it('a socket that closes during the shutdown is not kept', async () => {
    const f = setup();
    const { a, b } = await f.pair(A, B);
    f.gateway.onModuleDestroy();
    a.drop();
    expect(f.gateway.ghosts.size).toBe(0);
    void b;
  });
});
