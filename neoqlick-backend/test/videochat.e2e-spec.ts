import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import webpush from 'web-push';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { patternedPhoto } from './verification-fixtures.js';

const tag = randomUUID().slice(0, 8);
/** Nicknames are account usernames now: unique, lower-case, so each run gets its own. */
const nick = (name: string) => `${name.toLowerCase()}_${tag}`;
const ORIGIN = 'http://localhost:3000';
type Msg = { type: string; [key: string]: unknown };

/** A browser tab of the video chat: a socket plus the messages it received. */
class Tab {
  readonly inbox: Msg[] = [];
  private readonly closeCode: Promise<number>;
  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => this.inbox.push(JSON.parse(String(data)) as Msg));
    this.closeCode = new Promise((resolve) => socket.once('close', (code) => resolve(code)));
  }

  static open(url: string, origin = ORIGIN): Promise<Tab> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { origin });
      const tab = new Tab(socket);
      socket.once('open', () => resolve(tab));
      socket.once('unexpected-response', (_req, res) =>
        reject(new Error(`HTTP ${res.statusCode}`)),
      );
      socket.once('error', reject);
    });
  }

  send(message: Msg): void {
    this.socket.send(JSON.stringify(message));
  }

  /** Waits for the next message of `type` not seen yet, and consumes it. */
  async next(type: string): Promise<Msg> {
    let found: Msg | undefined;
    await vi.waitFor(
      () => {
        const index = this.inbox.findIndex((m) => m.type === type);
        if (index === -1) throw new Error(`no ${type}; got ${JSON.stringify(this.inbox)}`);
        found = this.inbox.splice(index, 1)[0];
      },
      { timeout: 3_000, interval: 20 },
    );
    return found as Msg;
  }

  closed(): Promise<number> {
    return this.closeCode;
  }
}

const nickProfile = (nickname: string) => ({
  nickname,
  gender: null,
  seeking: [],
  country: null,
  language: null,
  sameCountryOnly: false,
  sameLanguageOnly: false,
});

const settingsWithInterests = (gender: string | null, seeking: string[]) => ({
  nickname: null,
  gender,
  seeking,
  country: null,
  language: null,
  sameCountryOnly: false,
  sameLanguageOnly: false,
  interests: [],
});

const basicSettings = (gender: string | null, seeking: string[]) => ({
  nickname: null,
  gender,
  seeking,
  country: null,
  language: null,
  sameCountryOnly: false,
  sameLanguageOnly: false,
});

describe('Video chat (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let wsUrl: string;
  const sent: MailMessage[] = [];
  const users: Record<string, { id: string; auth: { Authorization: string } }> = {};
  const tabs: Tab[] = [];

  beforeAll(async () => {
    // Notifications on, with keys made for this run.
    const keys = webpush.generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    wsUrl = `ws://127.0.0.1:${port}/v1/videochat/ws`;
    prisma = app.get(PrismaService);
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
    const jwt = app.get(JwtService);
    for (const [key, role] of [
      ['admin', Role.ADMIN],
      ['ana', Role.CLIENT],
      ['ben', Role.CLIENT],
      ['cai', Role.CLIENT],
      ['dan', Role.CLIENT],
      ['eva', Role.CLIENT],
      ['fay', Role.CLIENT],
      ['gia', Role.CLIENT],
      ['hal', Role.CLIENT],
      ['ivo', Role.CLIENT],
      ['jon', Role.CLIENT],
      ['kim', Role.CLIENT],
      ['lia', Role.CLIENT],
    ] as const) {
      const email = `e2e-videochat-${key}-${tag}@neoqlick.test`;
      const user = await prisma.user.create({
        // A complete account: the apps read the name and the age from it.
        data: {
          email,
          name: key,
          role,
          passwordHash: 'x',
          username: nick(key),
          birthYear: 1995,
          adultConfirmedAt: new Date(),
        },
      });
      const token = await jwt.signAsync({
        sub: user.id,
        email,
        name: key,
        role,
      });
      users[key] = { id: user.id, auth: { Authorization: `Bearer ${token}` } };
    }
  });

  afterAll(async () => {
    for (const tab of tabs) tab.socket.terminate();
    if (prisma) {
      const ids = Object.values(users).map((user) => user.id);
      await prisma.activityLog.deleteMany({ where: { targetId: { in: ids } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  const server = () => app.getHttpServer();
  const onboard = (key: string) =>
    request(server())
      .put('/v1/videochat/me')
      .set(users[key]!.auth)
      // Each person from their own address: onboarding is limited per IP.
      .set('X-Forwarded-For', `10.7.0.${Object.keys(users).indexOf(key) + 1}`)
      .send({
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
      })
      .expect(200);
  const connect = async (key: string): Promise<Tab> => {
    const { body } = await request(server())
      .post('/v1/videochat/ticket')
      .set(users[key]!.auth)
      .expect(200);
    const tab = await Tab.open(wsUrl);
    tabs.push(tab);
    tab.send({ type: 'auth', ticket: body.ticket as string });
    await tab.next('ready');
    return tab;
  };

  it('asks for 18+ and the rules before giving a ticket', async () => {
    await request(server()).get('/v1/videochat/me').expect(401);
    const { body } = await request(server())
      .get('/v1/videochat/me')
      .set(users.ana!.auth)
      .expect(200);
    expect(body).toMatchObject({ onboarded: false, suspended: false });
    await request(server()).post('/v1/videochat/ticket').set(users.ana!.auth).expect(409);

    // The account must be complete: 409 with a code the website acts on.
    const bare = await prisma.user.create({
      data: { email: `e2e-videochat-bare-${tag}@neoqlick.test`, name: 'bare', passwordHash: 'x' },
    });
    const bareToken = await app.get(JwtService).signAsync({
      sub: bare.id,
      email: bare.email,
      name: 'bare',
      role: Role.CLIENT,
    });
    const incomplete = await request(server())
      .put('/v1/videochat/me')
      .set({ Authorization: `Bearer ${bareToken}` })
      .send({
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
      })
      .expect(409);
    expect(incomplete.body).toMatchObject({ code: 'ACCOUNT_INCOMPLETE', status: 409 });
    expect(await prisma.videochatProfile.findUnique({ where: { userId: bare.id } })).toBeNull();
    await request(server())
      .put('/v1/videochat/me')
      .set(users.ana!.auth)
      .send({ acceptTerms: false, termsVersion: VIDEOCHAT_TERMS_VERSION })
      .expect(400);

    for (const key of ['ana', 'ben', 'cai', 'dan']) {
      const { body: status } = await onboard(key);
      expect(status).toMatchObject({ onboarded: true });
    }
  });

  it('saves the public profile and filters, and shows how many people are online', async () => {
    const profile = {
      nickname: nick('Ana'),
      gender: 'WOMAN',
      seeking: [],
      country: 'ES',
      language: 'es',
      sameCountryOnly: false,
      sameLanguageOnly: false,
      interests: ['music', 'travel'],
    };
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.admin!.auth)
      .send(profile)
      .expect(409);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ana!.auth)
      .send({ ...profile, country: 'Spain' })
      .expect(400);
    // Interests: only from the list, at most five.
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ana!.auth)
      .send({ ...profile, interests: ['knitting'] })
      .expect(400);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ana!.auth)
      .send({ ...profile, interests: ['music', 'travel', 'books', 'art', 'food', 'pets'] })
      .expect(400);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ana!.auth)
      .send(profile)
      .expect(200, profile);
    const { body } = await request(server())
      .get('/v1/videochat/me')
      .set(users.ana!.auth)
      .expect(200);
    expect(body.profile).toEqual(profile);

    const { body: online } = await request(server()).get('/v1/videochat/online').expect(200);
    expect(online).toEqual({ online: expect.any(Number) });
  });

  const ticket = async (status: number) =>
    request(server()).post('/v1/videochat/ticket').set(users.ana!.auth).expect(status);

  it('hands out only relay TURN entries, and 503s in production without TURN', async () => {
    const config = app.get(AppConfigService);
    // Development and tests without TURN: every entry, policy 'all'.
    expect((await ticket(200)).body.iceTransportPolicy).toBe('all');

    const turn = vi.spyOn(config, 'turn', 'get').mockReturnValue({
      urls: ['stun:t.example:3478', 'turn:t.example:3479?transport=udp', 'turns:t.example:5349'],
      secret: 'secret',
      userKey: 'test-key',
    });
    const relay = (await ticket(200)).body;
    expect(relay.iceTransportPolicy).toBe('relay');
    expect(relay.iceServers).toHaveLength(1);
    expect(JSON.stringify(relay.iceServers)).not.toContain('stun:');
    expect(relay.iceServers[0].credential).toBeTruthy();
    expect(relay.expiresAt).toBeGreaterThan(relay.now);
    expect(relay.now).toBeGreaterThan(Date.now() - 60_000);
    turn.mockRestore();

    const production = vi.spyOn(config, 'isProduction', 'get').mockReturnValue(true);
    const none = await ticket(503);
    expect(none.body.code).toBe('VIDEOCHAT_UNAVAILABLE');
    production.mockRestore();
  });

  it('refuses sockets from other origins, and bad or reused tickets', async () => {
    await expect(Tab.open(wsUrl, 'https://evil.example')).rejects.toThrow('HTTP 403');
    const { appHostUrl, siteUrl } = app.get(AppConfigService);
    // The app host opens it; a neighbour whose name only starts the same does not.
    tabs.push(await Tab.open(wsUrl, appHostUrl));
    const neighbour = siteUrl.replace('://', '://apps.');
    await expect(Tab.open(wsUrl, neighbour)).rejects.toThrow('HTTP 403');

    const { body } = await request(server())
      .post('/v1/videochat/ticket')
      .set(users.ana!.auth)
      .expect(200);
    const first = await Tab.open(wsUrl);
    tabs.push(first);
    first.send({ type: 'auth', ticket: body.ticket as string });
    await first.next('ready');
    first.socket.close();

    const reused = await Tab.open(wsUrl);
    tabs.push(reused);
    reused.send({ type: 'auth', ticket: body.ticket as string });
    expect(await reused.next('error')).toEqual({ type: 'error', code: 'invalid-ticket' });
    expect(await reused.closed()).toBe(4401);

    const unauthenticated = await Tab.open(wsUrl);
    tabs.push(unauthenticated);
    unauthenticated.send({ type: 'join' });
    expect(await unauthenticated.next('error')).toEqual({
      type: 'error',
      code: 'not-authenticated',
    });
    unauthenticated.send({ type: 'nonsense' });
    expect(await unauthenticated.next('error')).toEqual({ type: 'error', code: 'bad-message' });
    unauthenticated.socket.close();
  });

  it('pairs two people, relays the call and the chat, and handles next', async () => {
    const ana = await connect('ana');
    const ben = await connect('ben');

    ana.send({ type: 'join' });
    await ana.next('waiting');
    ben.send({ type: 'join' });
    // Each side sees the other's public profile, never the account name.
    expect(await ben.next('matched')).toEqual({
      type: 'matched',
      initiator: true,
      ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
      // The token that takes the call back on a new socket (opaque, never an account).
      resume: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/),
      partner: {
        nickname: nick('Ana'),
        gender: 'WOMAN',
        country: 'ES',
        language: 'es',
        interests: ['music', 'travel'],
        verified: false,
        // The test connects from loopback: no country.
        connectedCountry: null,
      },
    });
    expect(await ana.next('matched')).toEqual({
      type: 'matched',
      initiator: false,
      ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
      // The token that takes the call back on a new socket (opaque, never an account).
      resume: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/),
      // A new member shows the username until they hide it.
      partner: {
        nickname: nick('Ben'),
        gender: null,
        country: null,
        language: null,
        interests: [],
        verified: false,
        connectedCountry: null,
      },
    });

    const offer = { sdp: { type: 'offer', sdp: 'v=0 fake offer' } };
    ben.send({ type: 'signal', data: offer });
    expect(await ana.next('signal')).toEqual({ type: 'signal', data: offer });
    const candidate = {
      candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0' },
    };
    ana.send({ type: 'signal', data: candidate });
    expect(await ben.next('signal')).toEqual({ type: 'signal', data: candidate });
    // Anything that is not an SDP or a candidate (a restart request, say) is refused, not relayed.
    ben.send({ type: 'signal', data: { restart: true } });
    expect(await ben.next('error')).toEqual({ type: 'error', code: 'bad-message' });

    ana.send({ type: 'chat', text: '  Hola!  ' });
    expect(await ben.next('chat')).toEqual({ type: 'chat', text: 'Hola!' });
    // Typing and quick reactions reach the partner; other emojis are refused.
    ana.send({ type: 'typing', on: true });
    expect(await ben.next('typing')).toEqual({ type: 'typing', on: true });
    ben.send({ type: 'react', emoji: '🔥' });
    expect(await ana.next('react')).toEqual({ type: 'react', emoji: '🔥' });
    ben.send({ type: 'react', emoji: '💩' });
    expect(await ben.next('error')).toEqual({ type: 'error', code: 'bad-message' });
    ana.send({ type: 'chat', text: 'x'.repeat(501) });
    expect(await ana.next('error')).toEqual({ type: 'error', code: 'bad-message' });

    // Next: ben leaves the call and waits (ana was his last partner, so not her again yet).
    ben.send({ type: 'next' });
    await ana.next('partner-left');
    await ben.next('waiting');
    ana.send({ type: 'join' });
    // She is told someone else waits but can't be paired with her now.
    expect(await ana.next('waiting')).toEqual({
      type: 'waiting',
      others: 1,
      filtered: false,
      widened: false,
    });

    // A third person gets one of them.
    const cai = await connect('cai');
    cai.send({ type: 'join' });
    await cai.next('matched');
    ben.send({ type: 'leave' });
    ana.send({ type: 'leave' });
    cai.send({ type: 'leave' });
    ana.socket.close();
    ben.socket.close();
    cai.socket.close();
  });

  it('report blocks the pair, stores the chat, and three reports suspend the account', async () => {
    const danTab = await connect('dan');
    const reporters = ['ana', 'ben', 'cai'];
    for (const [index, key] of reporters.entries()) {
      const reporter = await connect(key);
      danTab.send({ type: 'join' });
      await danTab.next('waiting');
      reporter.send({ type: 'join' });
      await reporter.next('matched');
      await danTab.next('matched');
      danTab.send({ type: 'chat', text: 'something rude' });
      await reporter.next('chat');
      reporter.send({ type: 'report', reason: 'HARASSMENT', details: 'Insults' });
      await reporter.next('reported');
      // The third report suspends dan: told, and disconnected.
      const last = index === reporters.length - 1;
      await danTab.next(last ? 'suspended' : 'partner-left');
      reporter.socket.close();
    }
    expect(await danTab.closed()).toBe(4403);

    const blocks = await prisma.videochatBlock.count({ where: { blockedId: users.dan!.id } });
    expect(blocks).toBe(3);
    await request(server()).post('/v1/videochat/ticket').set(users.dan!.auth).expect(403);

    // The team sees the reports with the chat, and can lift the suspension.
    await request(server()).get('/v1/admin/videochat/reports').set(users.ana!.auth).expect(403);
    const { body: reports } = await request(server())
      .get('/v1/admin/videochat/reports')
      .set(users.admin!.auth)
      .expect(200);
    const mine = (reports as Array<{ reported: { id: string }; transcript: unknown[] }>).filter(
      (report) => report.reported.id === users.dan!.id,
    );
    expect(mine).toHaveLength(3);
    expect(mine[0]).toMatchObject({
      reason: 'HARASSMENT',
      details: 'Insults',
      transcript: [{ from: 'reported', text: 'something rude' }],
      reported: { recentReports: 3 },
    });
    expect(mine[0]?.reported).toHaveProperty('suspendedAt');
    // Beside each report: the person's history.
    expect(mine[0]?.reported).toMatchObject({
      history: {
        reports: { open: 3, actioned: 0, dismissed: 0, total: 3 },
        reporters: 3,
        suspensions: 1,
        lastSuspension: { createdAt: expect.any(String) },
      },
    });

    const { body: suspensions } = await request(server())
      .get('/v1/admin/videochat/suspensions')
      .set(users.admin!.auth)
      .expect(200);
    expect(suspensions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user: expect.objectContaining({ id: users.dan!.id }) }),
      ]),
    );
    await request(server())
      .delete(`/v1/admin/videochat/suspensions/${users.dan!.id}`)
      .set(users.admin!.auth)
      .expect(204);
    await request(server()).post('/v1/videochat/ticket').set(users.dan!.auth).expect(200);

    const reportId = (mine[0] as unknown as { id: string }).id;
    await request(server())
      .post(`/v1/admin/videochat/reports/${reportId}/dismiss`)
      .set(users.admin!.auth)
      .expect(204);
    const { body: dismissed } = await request(server())
      .get('/v1/admin/videochat/reports?status=DISMISSED')
      .set(users.admin!.auth)
      .expect(200);
    expect(dismissed).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: reportId, status: 'DISMISSED' })]),
    );

    // The other two in bulk: dan is suspended once, both close as acted on, the dismissed one is
    // skipped.
    const ids = mine.map((report) => (report as unknown as { id: string }).id);
    await request(server())
      .post('/v1/admin/videochat/reports/bulk')
      .set(users.admin!.auth)
      .send({ ids, action: 'explode' })
      .expect(400);
    const { body: bulk } = await request(server())
      .post('/v1/admin/videochat/reports/bulk')
      .set(users.admin!.auth)
      .send({ ids, action: 'suspend', duration: '24h' })
      .expect(200);
    expect(bulk).toEqual({ done: 2, skipped: 1 });
    await request(server()).post('/v1/videochat/ticket').set(users.dan!.auth).expect(403);
    const actioned = await prisma.videochatReport.count({
      where: { id: { in: ids }, status: 'ACTIONED' },
    });
    expect(actioned).toBe(2);
    await request(server())
      .delete(`/v1/admin/videochat/suspensions/${users.dan!.id}`)
      .set(users.admin!.auth)
      .expect(204);
  });

  it('suspends at once and emails the team when someone reports a possible minor', async () => {
    const ana = await connect('ana');
    const cai = await connect('cai');
    // ana and cai haven't blocked each other.
    ana.send({ type: 'join' });
    await ana.next('waiting');
    cai.send({ type: 'join' });
    await cai.next('matched');
    const before = sent.length;
    cai.send({ type: 'report', reason: 'MINOR' });
    await cai.next('reported');
    await ana.next('suspended');
    expect(await ana.closed()).toBe(4403);
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    expect(sent.at(-1)?.subject).toBe('Video chat: possible minor reported');
    const { body: status } = await request(server())
      .get('/v1/videochat/me')
      .set(users.ana!.auth)
      .expect(200);
    expect(status).toMatchObject({ suspended: true, allowed: false });
    cai.socket.close();
  });
  it('lets a suspended person appeal once, and the team answer it', async () => {
    // ana was suspended by the report above, until the team reviews it.
    const me = () => request(server()).get('/v1/videochat/me').set(users.ana!.auth).expect(200);
    expect((await me()).body.suspension).toEqual({
      reason: 'Automatic: reported as possibly under 18',
      until: null,
      appeal: null,
    });
    await request(server())
      .post('/v1/videochat/appeal')
      .set(users.ben!.auth)
      .send({ message: 'I did nothing wrong at all' })
      .expect(409);
    await request(server())
      .post('/v1/videochat/appeal')
      .set(users.ana!.auth)
      .send({ message: 'short' })
      .expect(400);
    await request(server())
      .post('/v1/videochat/appeal')
      .set(users.ana!.auth)
      .send({ message: 'I am 31, happy to show an ID.' })
      .expect(204);
    await request(server())
      .post('/v1/videochat/appeal')
      .set(users.ana!.auth)
      .send({ message: 'Please, again, I am an adult.' })
      .expect(409);

    const appeals = async () =>
      (
        await request(server())
          .get('/v1/admin/videochat/appeals')
          .set(users.admin!.auth)
          .expect(200)
      ).body as Array<{ id: string; user: { id: string } }>;
    const appeal = (await appeals()).find((a) => a.user.id === users.ana!.id);
    expect(appeal).toMatchObject({
      message: 'I am 31, happy to show an ID.',
      status: 'OPEN',
      sanction: { reason: 'Automatic: reported as possibly under 18', until: null },
    });
    const before = sent.length;
    await request(server())
      .post(`/v1/admin/videochat/appeals/${appeal!.id}/reject`)
      .set(users.admin!.auth)
      .send({ response: 'Send us the ID first.' })
      .expect(204);
    await request(server())
      .post(`/v1/admin/videochat/appeals/${appeal!.id}/accept`)
      .set(users.admin!.auth)
      .send({})
      .expect(409);
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    expect(sent.at(-1)).toMatchObject({ to: expect.stringContaining('e2e-videochat-ana-') });
    expect(sent.at(-1)?.text).toContain('Send us the ID first.');
    expect((await me()).body).toMatchObject({
      suspended: true,
      suspension: { appeal: { status: 'REJECTED', response: 'Send us the ID first.' } },
    });

    // A new suspension (timed, from the team) can be appealed again; accepting lifts it.
    await request(server())
      .delete(`/v1/admin/videochat/suspensions/${users.ana!.id}`)
      .set(users.admin!.auth)
      .expect(204);
    await request(server())
      .post(`/v1/admin/videochat/users/${users.ana!.id}/suspend`)
      .set(users.admin!.auth)
      .send({ reason: 'Spam links', duration: '24h', category: 'SPAM' })
      .expect(204);
    const { body: status } = await me();
    const until = new Date(status.suspension.until as string).getTime();
    expect(until - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(status.suspension).toMatchObject({ reason: 'Spam links', appeal: null });
    await request(server())
      .post('/v1/videochat/appeal')
      .set(users.ana!.auth)
      .send({ message: 'It was a mistake, sorry.' })
      .expect(204);
    const second = (await appeals()).find((a) => a.user.id === users.ana!.id);
    await request(server())
      .post(`/v1/admin/videochat/appeals/${second!.id}/accept`)
      .set(users.admin!.auth)
      .send({ response: 'Welcome back.' })
      .expect(204);
    expect((await me()).body).toMatchObject({ suspended: false, suspension: null, allowed: true });

    // The person's page keeps the whole history, and the log has every step.
    const { body: detail } = await request(server())
      .get(`/v1/admin/videochat/users/${users.ana!.id}`)
      .set(users.admin!.auth)
      .expect(200);
    expect(detail.sanctions.map((s: { kind: string }) => s.kind)).toEqual([
      'LIFTED',
      'SUSPENDED',
      'LIFTED',
      'SUSPENDED',
    ]);
    expect(detail.sanctions[3]).toMatchObject({ by: null });
    expect(detail.sanctions[2]).toMatchObject({ by: { id: users.admin!.id } });
    expect(detail.appeals.map((a: { status: string }) => a.status)).toEqual([
      'ACCEPTED',
      'REJECTED',
    ]);
    expect(detail.reportsReceived).toHaveLength(1);
    expect(detail.reportsMade).toHaveLength(1);
    expect(detail.profile).toMatchObject({ nickname: nick('Ana') });
    const actions = await prisma.activityLog.findMany({
      where: { targetId: users.ana!.id, action: { startsWith: 'videochat.' } },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'videochat.suspended',
      'videochat.appeal_rejected',
      'videochat.unsuspended',
      'videochat.suspended',
      'videochat.appeal_accepted',
    ]);
  });

  it('matches only people whose filters fit both ways', async () => {
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ben!.auth)
      .send(basicSettings('MAN', ['WOMAN']))
      .expect(200);
    const ben = await connect('ben');
    ben.send({ type: 'join' });
    await ben.next('waiting');
    // cai has no gender: ben's filter leaves her out.
    let cai = await connect('cai');
    cai.send({ type: 'join' });
    await cai.next('waiting');
    cai.socket.close();
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.cai!.auth)
      .send(basicSettings('WOMAN', []))
      .expect(200);
    cai = await connect('cai');
    cai.send({ type: 'join' });
    expect(await cai.next('matched')).toMatchObject({ partner: { gender: 'MAN' } });
    ben.socket.close();
    cai.socket.close();
  });

  it("widens one wait: own filters off, the other person's still on", async () => {
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.ben!.auth)
      .send(settingsWithInterests('MAN', ['WOMAN']))
      .expect(200);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.cai!.auth)
      .send(settingsWithInterests(null, []))
      .expect(200);
    const ben = await connect('ben');
    ben.send({ type: 'join' });
    expect(await ben.next('waiting')).toMatchObject({ filtered: true, widened: false });
    const cai = await connect('cai');
    cai.send({ type: 'join' });
    await cai.next('waiting');
    // Ben searches without his filters this time: cai (no gender) fits now.
    ben.send({ type: 'widen' });
    expect(await ben.next('matched')).toMatchObject({ partner: { gender: null, interests: [] } });
    await cai.next('matched');
    ben.socket.close();
    cai.socket.close();
  });

  it("stores and removes a browser's push subscription", async () => {
    const subscription = {
      endpoint: `https://push.example.test/${tag}`,
      keys: { p256dh: 'BPublicKeyOfTheBrowser', auth: 'secretAuth' },
      locale: 'es',
    };
    // Before accepting the rules: no.
    await request(server())
      .put('/v1/videochat/push')
      .set(users.admin!.auth)
      .send(subscription)
      .expect(409);
    await onboard('dan');
    await request(server())
      .put('/v1/videochat/push')
      .set(users.dan!.auth)
      .send({ ...subscription, endpoint: 'http://push.example.test/insecure' })
      .expect(400);
    await request(server())
      .put('/v1/videochat/push')
      .set(users.dan!.auth)
      .send(subscription)
      .expect(204);
    const { body } = await request(server())
      .get('/v1/videochat/me')
      .set(users.dan!.auth)
      .expect(200);
    expect(body.pushPublicKey).toBe(process.env.VAPID_PUBLIC_KEY);
    expect(
      await prisma.videochatPushSubscription.count({
        where: { userId: users.dan!.id, endpoint: subscription.endpoint, locale: 'es' },
      }),
    ).toBe(1);

    await request(server())
      .delete('/v1/videochat/push')
      .set(users.dan!.auth)
      .send({ endpoint: subscription.endpoint })
      .expect(204);
    expect(await prisma.videochatPushSubscription.count({ where: { userId: users.dan!.id } })).toBe(
      0,
    );
  });

  it('makes contacts of two people who like each other, who can then call each other', async () => {
    await onboard('eva');
    await onboard('fay');
    // Eva hides her name: in a call, a contact or a ring nobody sees one.
    await request(server())
      .patch('/v1/videochat/profile')
      .set(users.eva!.auth)
      .send({ showName: false })
      .expect(200);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.fay!.auth)
      .send({
        nickname: nick('Fay'),
        gender: null,
        seeking: [],
        country: null,
        language: null,
        sameCountryOnly: false,
        sameLanguageOnly: false,
      })
      .expect(200);
    const eva = await connect('eva');
    const fay = await connect('fay');
    eva.send({ type: 'join' });
    await eva.next('waiting');
    fay.send({ type: 'join' });
    await fay.next('matched');
    await eva.next('matched');

    // One like is not a contact yet.
    eva.send({ type: 'like' });
    await eva.next('liked');
    const none = await request(server()).get('/v1/videochat/contacts').set(users.eva!.auth);
    expect(none.body.items).toEqual([]);
    fay.send({ type: 'like' });
    await fay.next('liked');
    expect(await eva.next('mutual')).toEqual({ type: 'mutual', nickname: nick('Fay') });
    expect(await fay.next('mutual')).toEqual({ type: 'mutual', nickname: null });
    const contacts = await request(server())
      .get('/v1/videochat/contacts')
      .set(users.eva!.auth)
      .expect(200);
    expect(contacts.body.items).toEqual([
      expect.objectContaining({
        contactId: users.fay!.id,
        nickname: nick('Fay'),
        online: true,
        busy: true,
      }),
    ]);

    // A call to a contact who is idle: declined.
    eva.send({ type: 'leave' });
    await fay.next('partner-left');
    fay.send({ type: 'leave' });
    eva.send({ type: 'call', contactId: users.fay!.id });
    const calling = await eva.next('calling');
    expect(calling).toMatchObject({ partner: { nickname: nick('Fay') } });
    const incoming = await fay.next('incoming');
    expect(incoming.callId).toBe(calling.callId);
    fay.send({ type: 'answer', callId: incoming.callId, accept: false });
    expect(await eva.next('call-ended')).toMatchObject({ reason: 'declined' });

    // While searching, the contact gets the call and accepts: a normal call, the caller offers.
    fay.send({ type: 'join' });
    await fay.next('waiting');
    eva.send({ type: 'call', contactId: users.fay!.id });
    const ring = await fay.next('incoming');
    fay.send({ type: 'answer', callId: ring.callId, accept: true });
    expect(await eva.next('matched')).toMatchObject({ initiator: true });
    expect(await fay.next('matched')).toMatchObject({
      initiator: false,
      partner: { nickname: null },
    });

    // Only contacts can call.
    const dan = await connect('dan');
    dan.send({ type: 'call', contactId: users.fay!.id });
    expect(await dan.next('error')).toEqual({ type: 'error', code: 'not-contact' });
    dan.socket.close();

    // Removing the contact ends it for both.
    eva.send({ type: 'leave' });
    await request(server())
      .delete(`/v1/videochat/contacts/${users.eva!.id}`)
      .set(users.fay!.auth)
      .expect(204);
    const after = await request(server()).get('/v1/videochat/contacts').set(users.eva!.auth);
    expect(after.body.items).toEqual([]);
    eva.send({ type: 'call', contactId: users.fay!.id });
    expect(await eva.next('error')).toEqual({ type: 'error', code: 'not-contact' });
    eva.socket.close();
    fay.socket.close();
  });

  it('runs group calls between mutual contacts, with blocks and reports', async () => {
    // Onboarded directly: the endpoint allows 10 a minute per IP.
    const now = new Date();
    await prisma.videochatProfile.createMany({
      data: ['gia', 'hal', 'ivo', 'jon'].map((key) => ({
        userId: users[key]!.id,
        adultConfirmedAt: now,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
        termsAcceptedAt: now,
      })),
    });
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.gia!.auth)
      .send({
        nickname: nick('Gia'),
        gender: null,
        seeking: [],
        country: null,
        language: null,
        sameCountryOnly: false,
        sameLanguageOnly: false,
      })
      .expect(200);
    const id = (key: string) => users[key]!.id;
    const pairs = [
      ['gia', 'hal'],
      ['gia', 'ivo'],
      ['hal', 'jon'],
    ];
    await prisma.videochatLike.createMany({
      data: pairs.flatMap(([a, b]) => [
        { fromId: id(a!), toId: id(b!) },
        { fromId: id(b!), toId: id(a!) },
      ]),
    });
    await prisma.videochatBlock.create({ data: { blockerId: id('ivo'), blockedId: id('jon') } });

    const gia = await connect('gia');
    expect(await gia.next('online')).toMatchObject({ count: expect.any(Number) });
    const hal = await connect('hal');
    const ivo = await connect('ivo');
    const jon = await connect('jon');

    // The first invitation starts the group; the contact accepts and gets the members.
    gia.send({ type: 'group-invite', contactId: id('hal') });
    const group = await gia.next('group');
    expect(group).toMatchObject({ members: [] });
    const invited = await hal.next('group-invited');
    expect(invited).toMatchObject({
      groupId: group.groupId,
      from: { nickname: nick('Gia') },
      size: 1,
    });
    hal.send({ type: 'group-answer', groupId: group.groupId, accept: true });
    const halGroup = await hal.next('group');
    expect(halGroup).toMatchObject({
      groupId: group.groupId,
      members: [{ memberId: group.self, profile: { nickname: nick('Gia') } }],
    });
    expect(await gia.next('group-joined')).toMatchObject({ member: { memberId: halGroup.self } });

    // Negotiation is relayed only to the member named.
    const offer = { sdp: { type: 'offer', sdp: 'v=0' } };
    hal.send({ type: 'group-signal', to: group.self, data: offer });
    expect(await gia.next('group-signal')).toEqual({
      type: 'group-signal',
      from: halGroup.self,
      data: offer,
    });

    // A second contact joins; the chat reaches everyone else.
    gia.send({ type: 'group-invite', contactId: id('ivo') });
    const ivoInvite = await ivo.next('group-invited');
    expect(ivoInvite.size).toBe(2);
    ivo.send({ type: 'group-answer', groupId: group.groupId, accept: true });
    const ivoGroup = await ivo.next('group');
    expect((ivoGroup.members as unknown[]).length).toBe(2);
    await gia.next('group-joined');
    await hal.next('group-joined');
    ivo.send({ type: 'group-chat', text: 'hola grupo' });
    expect(await gia.next('group-chat')).toEqual({
      type: 'group-chat',
      from: ivoGroup.self,
      text: 'hola grupo',
    });
    await hal.next('group-chat');

    // Nobody joins where a member blocked them, and the inviter learns nothing: it looks like an
    // invitation nobody answered. Only contacts can be invited.
    hal.send({ type: 'group-invite', contactId: id('jon') });
    gia.send({ type: 'group-invite', contactId: id('jon') });
    expect(await gia.next('group-invite-ended')).toMatchObject({ reason: 'not-contact' });
    expect(jon.inbox.some((m) => m.type === 'group-invited')).toBe(false);

    // The room lists contacts with whether they can be invited; members are busy elsewhere.
    gia.send({ type: 'group-contacts' });
    const listed = await gia.next('group-contacts');
    expect(listed.items).toEqual(
      expect.arrayContaining([
        { contactId: id('hal'), nickname: null, status: 'in-group' },
        { contactId: id('ivo'), nickname: null, status: 'in-group' },
      ]),
    );
    const contacts = await request(server()).get('/v1/videochat/contacts').set(users.jon!.auth);
    expect(contacts.body.items).toEqual([
      expect.objectContaining({ contactId: id('hal'), online: true, busy: true }),
    ]);

    // Reporting a member blocks them, keeps their messages and takes the reporter out.
    hal.send({ type: 'group-report', memberId: ivoGroup.self, reason: 'HARASSMENT' });
    await hal.next('reported');
    expect(await gia.next('group-left')).toEqual({ type: 'group-left', memberId: halGroup.self });
    await ivo.next('group-left');
    const report = await prisma.videochatReport.findFirstOrThrow({
      where: { reporterId: id('hal'), reportedId: id('ivo') },
    });
    expect(report.transcript).toEqual([
      expect.objectContaining({ from: 'reported', text: 'hola grupo' }),
    ]);
    hal.send({ type: 'group-chat', text: 'still here?' });
    expect(await hal.next('error')).toEqual({ type: 'error', code: 'not-in-group' });

    // Leaving: the last one may stay; an empty group is gone and its invitations end.
    ivo.send({ type: 'group-leave' });
    await gia.next('group-left');
    gia.send({ type: 'group-invite', contactId: id('hal') });
    await hal.next('group-invited');
    gia.send({ type: 'group-leave' });
    expect(await hal.next('group-invite-ended')).toMatchObject({ reason: 'gone' });
    hal.send({ type: 'group-answer', groupId: group.groupId, accept: true });
    expect(await hal.next('group-invite-ended')).toMatchObject({ reason: 'gone' });
    for (const tab of [gia, hal, ivo, jon]) tab.socket.close();
  });

  it("turns an account's peak time alerts on and off", async () => {
    await request(server())
      .put('/v1/videochat/push/peak')
      .set(users.jon!.auth)
      .send({ on: true })
      .expect(200, { on: true });
    const me = await request(server()).get('/v1/videochat/me').set(users.jon!.auth).expect(200);
    expect(me.body.peakAlerts).toBe(true);
    await request(server())
      .put('/v1/videochat/push/peak')
      .set(users.admin!.auth)
      .send({ on: true })
      .expect(409);
  });

  it('gives the team the usage history: active people, calls and waits by day and hour', async () => {
    // The calls of the tests above are logged when they end (fire and forget).
    await vi.waitFor(async () => expect(await prisma.videochatCallLog.count()).toBeGreaterThan(0));
    const { body } = await request(server())
      .get('/v1/admin/videochat/stats/history?days=7')
      .set(users.admin!.auth)
      .expect(200);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(
      new Date(),
    );
    expect(body.days).toHaveLength(7);
    const last = body.days.at(-1);
    expect(last.date).toBe(today);
    expect(last.activeUsers).toBeGreaterThanOrEqual(3);
    expect(last.newMembers).toBeGreaterThanOrEqual(3);
    expect(last.calls).toBeGreaterThanOrEqual(1);
    expect(last.avgDurationSec).toEqual(expect.any(Number));
    expect(last.avgWaitSec).toEqual(expect.any(Number));
    expect(last.reports).toBeGreaterThanOrEqual(3);
    expect(body.hours).toHaveLength(24);
    expect(body.hours.reduce((a: number, b: number) => a + b, 0)).toBe(body.totals.calls);
    expect(body.totals).toMatchObject({
      activeUsers: expect.any(Number),
      calls: expect.any(Number),
      longCalls: expect.any(Number),
      members: expect.any(Number),
      openReports: expect.any(Number),
      suspended: expect.any(Number),
    });

    const thirty = await request(server())
      .get('/v1/admin/videochat/stats/history')
      .set(users.admin!.auth)
      .expect(200);
    expect(thirty.body.days).toHaveLength(30);
    await request(server())
      .get('/v1/admin/videochat/stats/history?days=5')
      .set(users.admin!.auth)
      .expect(400);
    await request(server())
      .get('/v1/admin/videochat/stats/history')
      .set(users.ana!.auth)
      .expect(403);
  });

  it("counts each person's calls and lists suspicious accounts for the team", async () => {
    // The calls above were counted on both people's day (fire and forget).
    await vi.waitFor(async () => {
      const day = await prisma.videochatActiveDay.findFirst({
        where: { userId: users.ana!.id, calls: { gt: 0 } },
      });
      expect(day).not.toBeNull();
    });
    // A bot-like account: reported by one person, joined today, skipped at once in 20 of 20 calls.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(
      new Date(),
    );
    await prisma.videochatActiveDay.upsert({
      where: { day_userId: { day: new Date(`${today}T00:00:00Z`), userId: users.jon!.id } },
      create: {
        day: new Date(`${today}T00:00:00Z`),
        userId: users.jon!.id,
        calls: 20,
        shortCalls: 20,
        skippedFast: 20,
      },
      update: { calls: 20, shortCalls: 20, skippedFast: 20 },
    });
    await prisma.videochatReport.create({
      data: { reporterId: users.ivo!.id, reportedId: users.jon!.id, reason: 'SPAM' },
    });
    const list = async () =>
      (
        await request(server())
          .get('/v1/admin/videochat/suspicious')
          .set(users.admin!.auth)
          .expect(200)
      ).body as Array<{ userId: string; score: number; reasons: string[] }>;
    const jon = (await list()).find((item) => item.userId === users.jon!.id);
    expect(jon).toMatchObject({ reasons: expect.arrayContaining(['reported', 'skipped']) });
    expect(jon!.score).toBeGreaterThanOrEqual(6);

    await request(server())
      .post(`/v1/admin/videochat/users/${users.jon!.id}/not-suspicious`)
      .set(users.admin!.auth)
      .expect(204);
    expect((await list()).some((item) => item.userId === users.jon!.id)).toBe(false);
    // A new report after that brings it back.
    await prisma.videochatReport.create({
      data: { reporterId: users.hal!.id, reportedId: users.jon!.id, reason: 'SPAM' },
    });
    expect((await list()).some((item) => item.userId === users.jon!.id)).toBe(true);

    await request(server())
      .post(`/v1/admin/videochat/users/${users.admin!.id}/not-suspicious`)
      .set(users.admin!.auth)
      .expect(404);
    await request(server()).get('/v1/admin/videochat/suspicious').set(users.ana!.auth).expect(403);
  });
  it('verifies a person from a reviewed photo, shows the badge, and counts their week', async () => {
    const photo = await patternedPhoto(7);
    const upload = (key: string) =>
      request(server())
        .post('/v1/adult/verification?app=VIDEOCHAT')
        .set(users[key]!.auth)
        .field('consent', 'true')
        .attach('file', photo, 'me.jpg');
    await onboard('kim');
    await onboard('lia');
    const sentPhoto = await upload('kim').expect(201);
    expect(sentPhoto.body).toMatchObject({ status: 'PENDING', method: 'BODY' });
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.kim!.auth)
      .send(nickProfile(nick('Kim')))
      .expect(200);
    await request(server())
      .put('/v1/videochat/profile')
      .set(users.lia!.auth)
      .send(nickProfile(nick('Lia')))
      .expect(200);

    await request(server()).get('/v1/adult/verification/file').set(users.kim!.auth).expect(200);
    await request(server()).get('/v1/videochat/verification/file').set(users.kim!.auth).expect(404);
    await request(server())
      .get('/v1/admin/videochat/verifications')
      .set(users.kim!.auth)
      .expect(403);
    const queue = await request(server())
      .get('/v1/admin/videochat/verifications')
      .set(users.admin!.auth)
      .expect(200);
    expect(queue.body.items).toContainEqual(
      // The one queue of the 18+ apps.
      expect.objectContaining({
        userId: users.kim!.id,
        method: 'BODY',
        sourceApp: 'VIDEOCHAT',
      }),
    );
    await request(server())
      .get(`/v1/admin/videochat/verifications/${users.kim!.id}/file`)
      .set(users.admin!.auth)
      .expect(200);

    // Rejected with a note: the photo is gone, the person is told and may try again.
    sent.length = 0;
    await request(server())
      .post(`/v1/admin/videochat/verifications/${users.kim!.id}`)
      .set(users.admin!.auth)
      .send({ outcome: 'REJECT', note: 'No se ve el papel' })
      .expect(204);
    const rejected = await request(server())
      .get('/v1/videochat/me')
      .set(users.kim!.auth)
      .expect(200);
    expect(rejected.body.verification).toEqual({ status: 'REJECTED', note: 'No se ve el papel' });
    await request(server()).get('/v1/adult/verification/file').set(users.kim!.auth).expect(404);
    expect(sent.map((message) => message.to)).toEqual([`e2e-videochat-kim-${tag}@neoqlick.test`]);
    expect(sent[0]!.text).toContain('No se ve el papel');

    await upload('kim').expect(201);
    await request(server())
      .post(`/v1/admin/videochat/verifications/${users.kim!.id}`)
      .set(users.admin!.auth)
      .send({ outcome: 'APPROVE' })
      .expect(204);
    const approved = await request(server())
      .get('/v1/videochat/me')
      .set(users.kim!.auth)
      .expect(200);
    expect(approved.body.verification.status).toBe('APPROVED');
    await upload('kim').expect(409);

    // Partners and contacts see the badge.
    const kim = await connect('kim');
    const lia = await connect('lia');
    kim.send({ type: 'join' });
    await kim.next('waiting');
    lia.send({ type: 'join' });
    const seenByLia = await lia.next('matched');
    expect(seenByLia.partner).toMatchObject({ nickname: nick('Kim'), verified: true });
    expect((await kim.next('matched')).partner).toMatchObject({
      nickname: nick('Lia'),
      verified: false,
    });
    kim.send({ type: 'like' });
    await kim.next('liked');
    lia.send({ type: 'like' });
    await lia.next('liked');
    await lia.next('mutual');
    const contacts = await request(server())
      .get('/v1/videochat/contacts')
      .set(users.lia!.auth)
      .expect(200);
    expect(contacts.body.items[0]).toMatchObject({ nickname: nick('Kim'), verified: true });

    // Kim's week: one like received and one new contact.
    const stats = await request(server())
      .get('/v1/videochat/stats')
      .set(users.kim!.auth)
      .expect(200);
    expect(stats.body.week).toMatchObject({ likes: 1, contacts: 1 });
    expect(stats.body.previousWeek).toEqual({ chats: 0, likes: 0, contacts: 0 });

    // The team can take the badge away.
    await request(server())
      .delete(`/v1/admin/videochat/users/${users.kim!.id}/verification`)
      .set(users.admin!.auth)
      .expect(204);
    const revoked = await request(server())
      .get('/v1/videochat/me')
      .set(users.kim!.auth)
      .expect(200);
    expect(revoked.body.verification.status).toBe('NONE');
    kim.send({ type: 'leave' });
    lia.send({ type: 'leave' });
  });
});
