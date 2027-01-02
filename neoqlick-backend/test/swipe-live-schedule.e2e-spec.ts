import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { Role } from '../src/generated/prisma/client.js';
import { AccountRepository } from '../src/modules/auth/account.repository.js';
import { SwipeLiveScheduleService } from '../src/modules/swipe/swipe-live-schedule.service.js';
import { SwipeLiveStartService } from '../src/modules/swipe/swipe-live-start.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The cards of the Lives to come against a real database with a fake room API: the routes (the gate,
 * the range, whose card is whose, one card per host, who may see it), the link made by the start's
 * claim and its window, the round that tells who asked and the matches who did not (never both,
 * never neither), the races of a reminder put or taken back, a host who deletes the card, and an
 * account's deletion against the claim, the sweep, a restart, the team's routes, the export and the
 * deletion of an account. Entries are read from the centre's table: the push service is not on.
 */

vi.hoisted(() => {
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = 'e2e-room-key';
  process.env.LIVEKIT_API_SECRET = 'e2e-room-secret-e2e-room-secret-ok';
  process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
  process.env.SFU_BUDGET_UNITS = '60';
});

type Member = { id: string; nickname: string; email: string; auth: { Authorization: string } };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms);
/** Races are repeated: the outcome of each trial must hold, whoever got the lock first. */
const TRIALS = 12;

describe('Scheduled Lives (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let starts: SwipeLiveStartService;
  let schedules: SwipeLiveScheduleService;
  let seq = 0;

  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    updateParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `sc_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-schedule-${seq}-${tag}@neoqlick.test`,
        name: `Schedule ${seq}`,
        username: nickname,
        passwordHash: 'test-hash',
        role,
        isActive: true,
        birthYear: 1994,
        gender: 'MAN',
        country: 'ES',
        adultConfirmedAt: new Date(),
      },
    });
    await prisma.swipeProfile.create({
      data: {
        userId: user.id,
        nickname,
        gender: 'MAN',
        country: 'ES',
        birthYear: 1994,
        seeking: ['MAN', 'WOMAN', 'NONBINARY'],
        ageMin: 18,
        ageMax: 99,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        adultConfirmedAt: new Date(),
      },
    });
    const token = jwt.sign({ sub: user.id, email: user.email, role: user.role });
    return { id: user.id, nickname, email: user.email, auth: { Authorization: `Bearer ${token}` } };
  }

  const match = (a: Member, b: Member) =>
    prisma.swipeMatch.create({
      data: { userAId: a.id < b.id ? a.id : b.id, userBId: a.id < b.id ? b.id : a.id },
    });

  const create = (host: Member, body: Record<string, unknown>) =>
    request(server()).post('/v1/swipe/live-schedules').set(host.auth).send(body);
  const mine = (host: Member, after?: string) =>
    request(server())
      .get('/v1/swipe/live-schedules/mine')
      .query(after ? { after } : {})
      .set(host.auth);
  const list = (viewer: Member, after?: string) =>
    request(server())
      .get('/v1/swipe/live-schedules')
      .query(after ? { after } : {})
      .set(viewer.auth);
  const remind = (viewer: Member, id: string) =>
    request(server()).put(`/v1/swipe/live-schedules/${id}/reminder`).set(viewer.auth);
  const unremind = (viewer: Member, id: string) =>
    request(server()).delete(`/v1/swipe/live-schedules/${id}/reminder`).set(viewer.auth);
  const cancel = (host: Member, id: string) =>
    request(server()).delete(`/v1/swipe/live-schedules/${id}`).set(host.auth);

  /** A card made directly: for times the route refuses (an hour overdue) and for many at once. */
  const card = (host: Member, startsAt: Date, title = '') =>
    prisma.swipeLiveSchedule.create({ data: { hostId: host.id, startsAt, title } });

  /** A real Live on the SFU (the row, the host's seat and the fake room), as the start makes it. */
  async function startLive(host: Member, title = ''): Promise<string> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title, audience: 'DECK', consent: true, ackScreenshots: true, sfu: true })
      .expect(201);
    return res.body.id as string;
  }

  const entries = (userId: string, liveId: string) =>
    prisma.notification.findMany({
      where: {
        userId,
        app: 'SWIPE',
        kind: { in: ['LIVE_STARTED', 'LIVE_REMINDER'] },
        data: { path: ['liveId'], equals: liveId },
      },
      orderBy: { createdAt: 'asc' },
    });
  const kindsOf = async (userId: string, liveId: string) =>
    (await entries(userId, liveId)).map((entry) => entry.kind);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(rooms)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    starts = app.get(SwipeLiveStartService);
    schedules = app.get(SwipeLiveScheduleService);
  });

  const mineIds = async () => {
    const users = await prisma.user.findMany({
      where: { email: { endsWith: `${tag}@neoqlick.test` } },
      select: { id: true },
    });
    return users.map((u) => u.id);
  };

  beforeEach(async () => {
    const ids = await mineIds();
    await prisma.swipeLiveSchedule.deleteMany({ where: { hostId: { in: ids } } });
    await prisma.swipeLiveStream.updateMany({
      where: { hostId: { in: ids }, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await prisma.sfuSeat.deleteMany({});
    for (const fn of Object.values(rooms)) fn.mockReset();
    rooms.createRoom.mockResolvedValue({ sid: 'RM_1', creationTime: 1_000n });
    rooms.deleteRoom.mockResolvedValue(undefined);
    rooms.removeParticipant.mockResolvedValue(undefined);
    rooms.updateParticipant.mockResolvedValue(undefined);
    rooms.listRooms.mockResolvedValue([]);
    rooms.listParticipants.mockResolvedValue([]);
  });

  afterAll(async () => {
    if (prisma) {
      const ids = await mineIds();
      if (ids.length > 0) {
        await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
        await prisma.swipeMatch.deleteMany({
          where: { OR: [{ userAId: { in: ids } }, { userBId: { in: ids } }] },
        });
        await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
        await prisma.activityLog.deleteMany({ where: { actorId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.sfuSeat.deleteMany({});
    }
    await app?.close();
  });

  describe('making and keeping a card', () => {
    it('needs a signed-in member who accepted the rules, and refuses what is not a body', async () => {
      await request(server())
        .post('/v1/swipe/live-schedules')
        .send({ startsAt: at(DAY).toISOString() })
        .expect(401);
      await request(server()).get('/v1/swipe/live-schedules').expect(401);
      await request(server()).get('/v1/swipe/live-schedules/mine').expect(401);
      const host = await makeMember();
      await prisma.swipeProfile.update({
        where: { userId: host.id },
        data: { termsVersion: 'old' },
      });
      await create(host, { startsAt: at(DAY).toISOString() }).expect(409);
      await list(host).expect(409);
      await mine(host).expect(409);
      const other = await makeMember();
      await create(other, { title: 'x' }).expect(400);
      await create(other, { startsAt: 'tomorrow' }).expect(400);
      await create(other, { startsAt: at(DAY).toISOString(), audience: 'DECK' }).expect(400);
      expect(await prisma.swipeLiveSchedule.count({ where: { hostId: other.id } })).toBe(0);
    });

    it('keeps the time and the title, with the time from 5 minutes to a year ahead and no other', async () => {
      const host = await makeMember();
      const startsAt = at(2 * DAY).toISOString();
      const made = await create(host, { title: '  Friday\nnight ', startsAt }).expect(201);
      expect(made.body).toEqual({ id: expect.any(String), title: 'Friday night', startsAt });
      expect((await create(host, { startsAt }).expect(201)).body.title).toBe('');
      for (const outside of [at(MINUTE), at(-HOUR), at(366 * DAY)]) {
        const refused = await create(host, { startsAt: outside.toISOString() }).expect(400);
        expect(refused.body.errors).toEqual([expect.objectContaining({ path: 'startsAt' })]);
      }
      await create(host, { startsAt: at(6 * MINUTE).toISOString() }).expect(201);
      await create(host, { startsAt: at(364 * DAY).toISOString() }).expect(201);
    });

    it('refuses a title that shares a contact, naming the field and not the text', async () => {
      const host = await makeMember();
      const refused = await create(host, {
        title: 'write me at ana@example.com',
        startsAt: at(DAY).toISOString(),
      }).expect(400);
      expect(refused.body.errors).toEqual([expect.objectContaining({ path: 'title' })]);
      expect(JSON.stringify(refused.body)).not.toContain('ana@example.com');
      expect(await prisma.swipeLiveSchedule.count({ where: { hostId: host.id } })).toBe(0);
    });

    it("is refused to a member in the start's own situation (a suspension), and puts no limit on how many", async () => {
      const host = await makeMember();
      for (let n = 0; n < 8; n++) {
        await create(host, { startsAt: at(DAY + n * MINUTE).toISOString() }).expect(201);
      }
      await prisma.swipeProfile.update({
        where: { userId: host.id },
        data: { suspendedAt: new Date(), suspendedUntil: at(DAY) },
      });
      await create(host, { startsAt: at(DAY).toISOString() }).expect(403);
      expect(await prisma.swipeLiveSchedule.count({ where: { hostId: host.id } })).toBe(8);
    });

    it("lists the host's own cards, soonest first, 50 a page, with a cursor only while there are more", async () => {
      const host = await makeMember();
      const stranger = await makeMember();
      await prisma.swipeLiveSchedule.createMany({
        data: Array.from({ length: 51 }, (_, n) => ({
          hostId: host.id,
          title: `T${n}`,
          startsAt: at(DAY + n * MINUTE),
        })),
      });
      await card(stranger, at(DAY));
      const first = await mine(host).expect(200);
      expect(first.body.items).toHaveLength(50);
      expect(first.body.items[0].title).toBe('T0');
      expect(first.body.next).toEqual(expect.any(String));
      const second = await mine(host, first.body.next).expect(200);
      expect(second.body.items.map((item: { title: string }) => item.title)).toEqual(['T50']);
      expect(second.body.next).toBeNull();
      await mine(host, 'not-a-cursor').expect(400);
    });

    it("changes the title and the time of the host's own card and keeps its reminders", async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = (await create(host, { title: 'A', startsAt: at(DAY).toISOString() }).expect(201))
        .body;
      await remind(viewer, made.id).expect(204);
      const moved = at(3 * DAY).toISOString();
      const patched = await request(server())
        .patch(`/v1/swipe/live-schedules/${made.id}`)
        .set(host.auth)
        .send({ title: 'B', startsAt: moved })
        .expect(200);
      expect(patched.body).toEqual({ id: made.id, title: 'B', startsAt: moved });
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(1);
      await request(server())
        .patch(`/v1/swipe/live-schedules/${made.id}`)
        .set(host.auth)
        .send({})
        .expect(400);
      await request(server())
        .patch(`/v1/swipe/live-schedules/${made.id}`)
        .set(host.auth)
        .send({ startsAt: at(MINUTE).toISOString() })
        .expect(400);
      // Not the viewer's, and not there at all.
      await request(server())
        .patch(`/v1/swipe/live-schedules/${made.id}`)
        .set(viewer.auth)
        .send({ title: 'mine now' })
        .expect(404);
      await request(server())
        .patch(`/v1/swipe/live-schedules/${randomUUID()}`)
        .set(host.auth)
        .send({ title: 'x' })
        .expect(404);
    });

    it("deletes the host's own card with its reminders, and answers 204 for anything else", async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = (await create(host, { startsAt: at(DAY).toISOString() }).expect(201)).body;
      await remind(viewer, made.id).expect(204);
      await cancel(viewer, made.id).expect(204);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(1);
      await cancel(host, made.id).expect(204);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(0);
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(0);
      await cancel(host, made.id).expect(204);
      await cancel(host, randomUUID()).expect(204);
    });
  });

  describe('the cards of other people', () => {
    it('shows one card per host, soonest first, with the host as the card shows them', async () => {
      const ana = await makeMember();
      const bob = await makeMember();
      const viewer = await makeMember();
      await card(ana, at(3 * DAY), 'Ana later');
      const first = await card(ana, at(DAY), 'Ana first');
      const second = await card(bob, at(2 * DAY), 'Bob');
      await card(viewer, at(DAY / 2), 'Mine');
      const page = await list(viewer).expect(200);
      expect(page.body.items).toEqual([
        {
          id: first.id,
          title: 'Ana first',
          startsAt: first.startsAt.toISOString(),
          host: { nickname: ana.nickname, verified: false, photoId: null },
          reminded: false,
        },
        {
          id: second.id,
          title: 'Bob',
          startsAt: second.startsAt.toISOString(),
          host: { nickname: bob.nickname, verified: false, photoId: null },
          reminded: false,
        },
      ]);
      expect(page.body.next).toBeNull();
      expect(JSON.stringify(page.body)).not.toContain(ana.id);
      expect(JSON.stringify(page.body)).not.toContain(ana.email);
    });

    it('leaves out a host with a block either way, one out of standing, and says nothing of why', async () => {
      const viewer = await makeMember();
      const blockedByMe = await makeMember();
      const blockingMe = await makeMember();
      const suspended = await makeMember();
      const deactivated = await makeMember();
      const fine = await makeMember();
      for (const host of [blockedByMe, blockingMe, suspended, deactivated, fine]) {
        await card(host, at(DAY), host.nickname);
      }
      await prisma.swipeBlock.create({ data: { blockerId: viewer.id, blockedId: blockedByMe.id } });
      await prisma.swipeBlock.create({ data: { blockerId: blockingMe.id, blockedId: viewer.id } });
      await prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: at(DAY) },
      });
      await prisma.user.update({ where: { id: deactivated.id }, data: { isActive: false } });
      const page = await list(viewer).expect(200);
      expect(page.body.items.map((item: { title: string }) => item.title)).toEqual([fine.nickname]);
    });

    it("fills a page of 20 and a second page never shows a host's second card", async () => {
      const viewer = await makeMember();
      const hosts: Member[] = [];
      for (let n = 0; n < 22; n++) hosts.push(await makeMember());
      for (const [n, host] of hosts.entries()) {
        await card(host, at(DAY + n * MINUTE), `first ${n}`);
        // Every host has a second card that comes before the later hosts' first ones.
        await card(host, at(DAY + (n + 30) * MINUTE), `second ${n}`);
      }
      const first = await list(viewer).expect(200);
      expect(first.body.items).toHaveLength(20);
      expect(first.body.next).toEqual(expect.any(String));
      const second = await list(viewer, first.body.next).expect(200);
      const titles = [...first.body.items, ...second.body.items].map(
        (item: { title: string }) => item.title,
      );
      expect(titles).toEqual(hosts.map((_, n) => `first ${n}`));
      expect(second.body.next).toBeNull();
    });

    it('is not short or empty with a cursor while cards are left: a page whose candidates are not for the caller', async () => {
      const viewer = await makeMember();
      const hidden: Member[] = [];
      for (let n = 0; n < 45; n++) hidden.push(await makeMember());
      const fine = await makeMember();
      for (const [n, host] of hidden.entries()) {
        await card(host, at(DAY + n * MINUTE));
        await prisma.swipeBlock.create({ data: { blockerId: host.id, blockedId: viewer.id } });
      }
      const last = await card(fine, at(DAY + 50 * MINUTE), 'The one');
      const page = await list(viewer).expect(200);
      expect(page.body.items.map((item: { id: string }) => item.id)).toEqual([last.id]);
      expect(page.body.next).toBeNull();
    });

    it('a card of a linked Live and one an hour overdue are not listed', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      await card(host, at(-2 * HOUR));
      const live = await startLive(host);
      await prisma.swipeLiveSchedule.create({
        data: { hostId: host.id, startsAt: at(MINUTE), liveId: live },
      });
      expect((await list(viewer).expect(200)).body.items).toEqual([]);
    });

    it('says which cards the caller asked about', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = (await create(host, { startsAt: at(DAY).toISOString() }).expect(201)).body;
      expect((await list(viewer).expect(200)).body.items[0].reminded).toBe(false);
      await remind(viewer, made.id).expect(204);
      expect((await list(viewer).expect(200)).body.items[0].reminded).toBe(true);
      await unremind(viewer, made.id).expect(204);
      expect((await list(viewer).expect(200)).body.items[0].reminded).toBe(false);
    });
  });

  describe('"Remind me"', () => {
    it('is written once, taken back with 204 whether it was there or not', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = (await create(host, { startsAt: at(DAY).toISOString() }).expect(201)).body;
      await remind(viewer, made.id).expect(204);
      await remind(viewer, made.id).expect(204);
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(1);
      await unremind(viewer, made.id).expect(204);
      await unremind(viewer, made.id).expect(204);
      await unremind(viewer, randomUUID()).expect(204);
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(0);
    });

    it("is 404, with the same body, for a card that is gone, the caller's own, one of a host who hides, or a linked one", async () => {
      const viewer = await makeMember();
      const host = await makeMember();
      const blocking = await makeMember();
      const suspended = await makeMember();
      const own = await card(viewer, at(DAY));
      const blocked = await card(blocking, at(DAY));
      const away = await card(suspended, at(DAY));
      await prisma.swipeBlock.create({ data: { blockerId: blocking.id, blockedId: viewer.id } });
      await prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: at(DAY) },
      });
      const live = await startLive(host);
      const linked = await prisma.swipeLiveSchedule.create({
        data: { hostId: host.id, startsAt: at(MINUTE), liveId: live },
      });
      const bodies: unknown[] = [];
      for (const id of [randomUUID(), own.id, blocked.id, away.id, linked.id]) {
        const res = await remind(viewer, id).expect(404);
        // The address that was asked and the request's own number differ always and tell nothing.
        bodies.push({ ...res.body, instance: undefined, requestId: undefined });
      }
      expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
      expect(await prisma.swipeLiveReminder.count({ where: { userId: viewer.id } })).toBe(0);
    });

    it('puts no limit on how many cards one person asks about', async () => {
      const viewer = await makeMember();
      const host = await makeMember();
      const cards = await Promise.all(
        Array.from({ length: 12 }, (_, n) => card(host, at(DAY + n * MINUTE))),
      );
      for (const one of cards) await remind(viewer, one.id).expect(204);
      expect(await prisma.swipeLiveReminder.count({ where: { userId: viewer.id } })).toBe(12);
    });
  });

  describe("the link made by the start's claim", () => {
    it('links the card when the host starts 50 minutes late or 45 early, and copies its title to a Live with none', async () => {
      for (const offset of [-50 * MINUTE, 45 * MINUTE]) {
        const host = await makeMember();
        const made = await card(host, at(offset), 'From the card');
        const id = await startLive(host);
        await starts.onAir(id, new Date());
        const live = await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } });
        expect(live.title).toBe('From the card');
        // The round is over and the card is finished with it.
        expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(0);
      }
    });

    it('keeps the title a Live has', async () => {
      const host = await makeMember();
      await card(host, at(MINUTE), 'From the card');
      const id = await startLive(host, 'My own title');
      await starts.onAir(id, new Date());
      expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).title).toBe(
        'My own title',
      );
    });

    // The minute sweep never runs in the tests (its timer starts only outside them: see the unit
    // spec), so the card an hour overdue is still there to be seen.
    it('links nothing more than an hour away: the card stays for the sweep and nobody is told', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const late = await card(host, at(-70 * MINUTE), 'Late');
      const early = await card(host, at(2 * HOUR), 'Far');
      await prisma.swipeLiveReminder.createMany({
        data: [
          { scheduleId: late.id, userId: viewer.id },
          { scheduleId: early.id, userId: viewer.id },
        ],
      });
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).title).toBe('');
      expect(await kindsOf(viewer.id, id)).toEqual([]);
      expect(await prisma.swipeLiveSchedule.count({ where: { hostId: host.id } })).toBe(2);
    });

    it('links the nearest of two in the window and leaves the other', async () => {
      const host = await makeMember();
      const far = await card(host, at(40 * MINUTE), 'Far');
      const near = await card(host, at(-10 * MINUTE), 'Near');
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).title).toBe(
        'Near',
      );
      expect(await prisma.swipeLiveSchedule.count({ where: { id: near.id } })).toBe(0);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: far.id } })).toBe(1);
    });

    it("is the host's own card that is linked, never another host's", async () => {
      const host = await makeMember();
      const other = await makeMember();
      const theirs = await card(other, at(MINUTE), 'Theirs');
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).title).toBe('');
      expect(await prisma.swipeLiveSchedule.count({ where: { id: theirs.id } })).toBe(1);
    });

    it('a start that fails or is never announced links nothing and loses no reminder', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = await card(host, at(MINUTE), 'Kept');
      await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: viewer.id } });
      rooms.createRoom.mockRejectedValue(new Error('room api down'));
      await request(server())
        .post('/v1/swipe/live')
        .set(host.auth)
        .send({ title: '', audience: 'DECK', consent: true, ackScreenshots: true, sfu: true })
        .expect(503);
      expect(
        await prisma.swipeLiveSchedule.findUniqueOrThrow({ where: { id: made.id } }),
      ).toMatchObject({ liveId: null });
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(1);
    });

    it('a second claim of the same Live neither links nor tells again', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: viewer.id } });
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      await starts.onAir(id, new Date());
      expect(await kindsOf(viewer.id, id)).toEqual(['LIVE_REMINDER']);
    });
  });

  describe('who is told', () => {
    it('tells who asked with LIVE_REMINDER and the other matches with LIVE_STARTED, never both and never neither', async () => {
      const host = await makeMember();
      const asked = await makeMember();
      const askedMatch = await makeMember();
      const plainMatch = await makeMember();
      const stranger = await makeMember();
      await match(host, askedMatch);
      await match(host, plainMatch);
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.createMany({
        data: [asked, askedMatch].map((member) => ({ scheduleId: made.id, userId: member.id })),
      });
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      expect(await kindsOf(asked.id, id)).toEqual(['LIVE_REMINDER']);
      expect(await kindsOf(askedMatch.id, id)).toEqual(['LIVE_REMINDER']);
      expect(await kindsOf(plainMatch.id, id)).toEqual(['LIVE_STARTED']);
      expect(await kindsOf(stranger.id, id)).toEqual([]);
      const reminder = (await entries(asked.id, id))[0]!;
      expect(reminder.actorId).toBe(host.id);
      expect(reminder.data).toEqual({ liveId: id });
    });

    it('tells a card with no reminders the matches only, as before', async () => {
      const host = await makeMember();
      const friend = await makeMember();
      await match(host, friend);
      await card(host, at(MINUTE));
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      expect(await kindsOf(friend.id, id)).toEqual(['LIVE_STARTED']);
    });

    it('tells nothing to a person who blocked the host, was suspended or left Swipe after asking', async () => {
      const host = await makeMember();
      const blocker = await makeMember();
      const suspended = await makeMember();
      const gone = await makeMember();
      const kept = await makeMember();
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.createMany({
        data: [blocker, suspended, gone, kept].map((member) => ({
          scheduleId: made.id,
          userId: member.id,
        })),
      });
      await prisma.swipeBlock.create({ data: { blockerId: blocker.id, blockedId: host.id } });
      await prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: at(DAY) },
      });
      await prisma.user.update({ where: { id: gone.id }, data: { isActive: false } });
      const id = await startLive(host);
      await starts.onAir(id, new Date());
      for (const member of [blocker, suspended, gone]) {
        expect(await kindsOf(member.id, id)).toEqual([]);
      }
      expect(await kindsOf(kept.id, id)).toEqual(['LIVE_REMINDER']);
    });

    it('tells a match that ended after the reminder when the Live is for the deck, not when it is for matches', async () => {
      const host = await makeMember();
      const exMatch = await makeMember();
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: exMatch.id } });
      const deck = await startLive(host);
      await starts.onAir(deck, new Date());
      expect(await kindsOf(exMatch.id, deck)).toEqual(['LIVE_REMINDER']);

      await prisma.swipeLiveStream.update({
        where: { id: deck },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      const again = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.create({ data: { scheduleId: again.id, userId: exMatch.id } });
      const onlyMatches = await request(server())
        .post('/v1/swipe/live')
        .set(host.auth)
        .send({ title: '', audience: 'MATCHES', consent: true, ackScreenshots: true, sfu: true })
        .expect(201);
      await starts.onAir(onlyMatches.body.id, new Date());
      expect(await kindsOf(exMatch.id, onlyMatches.body.id)).toEqual([]);
    });

    it('is no entry for a Live that ended before the round reached the person', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: viewer.id } });
      const id = await startLive(host);
      await prisma.swipeLiveStream.update({
        where: { id },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      await starts.onAir(id, new Date());
      expect(await kindsOf(viewer.id, id)).toEqual([]);
    });
  });

  describe('a reminder put or taken back while the link is made', () => {
    it('is told exactly when the put was accepted: the card is either linked before it (404) or after it (told)', async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const host = await makeMember();
        const stranger = await makeMember();
        const friend = await makeMember();
        await match(host, friend);
        const made = await card(host, at(MINUTE));
        const id = await startLive(host);
        const [, forStranger, forFriend] = await Promise.all([
          starts.onAir(id, new Date()),
          remind(stranger, made.id),
          remind(friend, made.id),
        ]);
        expect([204, 404]).toContain(forStranger.status);
        expect([204, 404]).toContain(forFriend.status);
        expect(await kindsOf(stranger.id, id)).toEqual(
          forStranger.status === 204 ? ['LIVE_REMINDER'] : [],
        );
        // A match is told once, with one kind: the one that its put says, never both and never neither.
        expect(await kindsOf(friend.id, id)).toEqual(
          forFriend.status === 204 ? ['LIVE_REMINDER'] : ['LIVE_STARTED'],
        );
        // Each trial's host holds a seat; the budget has room for a few, not for every trial.
        await prisma.sfuSeat.deleteMany({});
      }
    });

    it('a reminder taken back is either gone before the link (the match is told with the start) or frozen after it (told as asked)', async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const host = await makeMember();
        const friend = await makeMember();
        await match(host, friend);
        const made = await card(host, at(MINUTE));
        await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: friend.id } });
        const id = await startLive(host);
        const [, taken] = await Promise.all([
          starts.onAir(id, new Date()),
          unremind(friend, made.id),
        ]);
        expect(taken.status).toBe(204);
        const kinds = await kindsOf(friend.id, id);
        expect(kinds).toHaveLength(1);
        expect(['LIVE_REMINDER', 'LIVE_STARTED']).toContain(kinds[0]);
        // Each trial's host holds a seat; the budget has room for a few, not for every trial.
        await prisma.sfuSeat.deleteMany({});
      }
    });

    it('a host who deletes the card at the same moment: it is gone either way, and the reminders go out only if it was linked', async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const host = await makeMember();
        const stranger = await makeMember();
        const made = await card(host, at(MINUTE), 'From the card');
        await prisma.swipeLiveReminder.create({
          data: { scheduleId: made.id, userId: stranger.id },
        });
        const id = await startLive(host);
        const [, deleted] = await Promise.all([
          starts.onAir(id, new Date()),
          cancel(host, made.id),
        ]);
        expect(deleted.status).toBe(204);
        expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(0);
        const linked =
          (await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).title ===
          'From the card';
        expect(await kindsOf(stranger.id, id)).toEqual(linked ? ['LIVE_REMINDER'] : []);
        // Each trial's host holds a seat; the budget has room for a few, not for every trial.
        await prisma.sfuSeat.deleteMany({});
      }
    });

    it("an account's deletion against the claim ends in one of the two, with no deadlock reaching either", async () => {
      const accounts = app.get(AccountRepository);
      for (let trial = 0; trial < TRIALS; trial++) {
        const host = await makeMember();
        const stranger = await makeMember();
        const made = await card(host, at(MINUTE));
        await prisma.swipeLiveReminder.create({
          data: { scheduleId: made.id, userId: stranger.id },
        });
        const id = await startLive(host);
        await Promise.all([starts.onAir(id, new Date()), accounts.delete(host.id)]);
        expect(await prisma.user.count({ where: { id: host.id } })).toBe(0);
        expect(await prisma.swipeLiveSchedule.count({ where: { hostId: host.id } })).toBe(0);
        expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(0);
        // Each trial's host holds a seat; the budget has room for a few, not for every trial.
        await prisma.sfuSeat.deleteMany({});
      }
    });
  });

  describe('the sweep and a restart', () => {
    it('deletes an unlinked card an hour after its time, with its reminders, and tells nobody', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const overdue = await card(host, at(-61 * MINUTE));
      const recent = await card(host, at(-30 * MINUTE));
      const coming = await card(host, at(DAY));
      await prisma.swipeLiveReminder.create({
        data: { scheduleId: overdue.id, userId: viewer.id },
      });
      await schedules.sweep(new Date());
      const left = await prisma.swipeLiveSchedule.findMany({ where: { hostId: host.id } });
      expect(left.map((one) => one.id).toSorted()).toEqual([recent.id, coming.id].toSorted());
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: overdue.id } })).toBe(0);
      expect(await prisma.notification.count({ where: { userId: viewer.id } })).toBe(0);
    });

    it('deletes a linked card whose Live is no longer on air and keeps one whose Live is', async () => {
      const ended = await makeMember();
      const onAir = await makeMember();
      const endedLive = await startLive(ended);
      const airLive = await startLive(onAir);
      const cut = await prisma.swipeLiveSchedule.create({
        data: { hostId: ended.id, startsAt: at(MINUTE), liveId: endedLive },
      });
      const running = await prisma.swipeLiveSchedule.create({
        data: { hostId: onAir.id, startsAt: at(MINUTE), liveId: airLive },
      });
      await prisma.swipeLiveStream.update({
        where: { id: endedLive },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      await schedules.sweep(new Date());
      expect(await prisma.swipeLiveSchedule.count({ where: { id: cut.id } })).toBe(0);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: running.id } })).toBe(1);
    });

    it('a restart deletes the cards that a dead round had linked, before the first claim, and nothing else', async () => {
      const host = await makeMember();
      const other = await makeMember();
      const live = await startLive(host);
      const dead = await prisma.swipeLiveSchedule.create({
        data: { hostId: host.id, startsAt: at(MINUTE), liveId: live },
      });
      const upcoming = await card(other, at(DAY));
      // A new process: its own service, its own boot.
      const fresh = new SwipeLiveStartService(
        { registerOnAir: () => undefined } as never,
        app.get(SwipeLiveStartService)['repository'],
        app.get(SwipeLiveStartService)['schedules'],
        app.get(SwipeLiveStartService)['push'],
      );
      fresh.onApplicationBootstrap();
      await fresh.boot();
      expect(await prisma.swipeLiveSchedule.count({ where: { id: dead.id } })).toBe(0);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: upcoming.id } })).toBe(1);
    });

    it('sends nothing of the rest of a round after a restart: the claim of that Live is taken', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = await card(host, at(MINUTE));
      await prisma.swipeLiveReminder.create({ data: { scheduleId: made.id, userId: viewer.id } });
      const id = await startLive(host);
      await prisma.swipeLiveStream.update({
        where: { id },
        data: { startNotifiedAt: new Date() },
      });
      await starts.onAir(id, new Date());
      expect(await kindsOf(viewer.id, id)).toEqual([]);
    });
  });

  describe('the team, the export and the deletion', () => {
    it('lists the upcoming cards with the host as the Lives screen shows them, and removes one with a record', async () => {
      const admin = await makeMember(Role.ADMIN);
      const host = await makeMember();
      const member = await makeMember();
      const made = await card(host, at(DAY), 'To remove');
      const live = await startLive(member);
      const linked = await prisma.swipeLiveSchedule.create({
        data: { hostId: member.id, startsAt: at(MINUTE), liveId: live },
      });
      await request(server()).get('/v1/admin/swipe/live-schedules').set(host.auth).expect(403);
      await request(server())
        .delete(`/v1/admin/swipe/live-schedules/${made.id}`)
        .set(host.auth)
        .expect(403);
      const listed = await request(server())
        .get('/v1/admin/swipe/live-schedules')
        .set(admin.auth)
        .expect(200);
      const one = listed.body.items.find((item: { id: string }) => item.id === made.id);
      expect(one).toEqual({
        id: made.id,
        title: 'To remove',
        startsAt: made.startsAt.toISOString(),
        host: { id: host.id, nickname: host.nickname, email: host.email },
      });
      expect(listed.body.items.some((item: { id: string }) => item.id === linked.id)).toBe(false);
      expect(listed.body).toHaveProperty('next');

      await request(server())
        .delete(`/v1/admin/swipe/live-schedules/${made.id}`)
        .set(admin.auth)
        .expect(204);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(0);
      const record = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'swipe.live_schedule_removed', targetId: made.id },
      });
      expect(record.actorId).toBe(admin.id);
      await request(server())
        .delete(`/v1/admin/swipe/live-schedules/${made.id}`)
        .set(admin.auth)
        .expect(404);
      // A linked card is its round's.
      await request(server())
        .delete(`/v1/admin/swipe/live-schedules/${linked.id}`)
        .set(admin.auth)
        .expect(404);
    });

    it("the export lists the person's own cards, and the time they asked and the Live's time, never the host", async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const made = await card(host, at(DAY), 'Mine');
      await remind(viewer, made.id).expect(204);
      const hostExport = await request(server())
        .get('/v1/auth/me/export')
        .set(host.auth)
        .expect(200);
      expect(hostExport.body.swipe.liveSchedules).toEqual([
        { title: 'Mine', startsAt: made.startsAt.toISOString() },
      ]);
      expect(hostExport.body.swipe.liveReminders).toEqual([]);
      const viewerExport = await request(server())
        .get('/v1/auth/me/export')
        .set(viewer.auth)
        .expect(200);
      expect(viewerExport.body.swipe.liveReminders).toEqual([
        { askedAt: expect.any(String), startsAt: made.startsAt.toISOString() },
      ]);
      expect(viewerExport.body.swipe.liveSchedules).toEqual([]);
      const text = JSON.stringify(viewerExport.body.swipe);
      expect(text).not.toContain(host.id);
      expect(text).not.toContain(host.nickname);
      expect(text).not.toContain('Mine');
    });

    it("an account's deletion takes its cards with their reminders, and a person's takes only theirs", async () => {
      const host = await makeMember();
      const ana = await makeMember();
      const bob = await makeMember();
      const made = await card(host, at(DAY));
      await prisma.swipeLiveReminder.createMany({
        data: [ana, bob].map((member) => ({ scheduleId: made.id, userId: member.id })),
      });
      await prisma.user.delete({ where: { id: ana.id } });
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(1);
      expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(1);
      await prisma.user.delete({ where: { id: host.id } });
      expect(await prisma.swipeLiveSchedule.count({ where: { id: made.id } })).toBe(0);
      expect(await prisma.swipeLiveReminder.count({ where: { scheduleId: made.id } })).toBe(0);
    });

    it('the Lives list says this API has the cards', async () => {
      const viewer = await makeMember();
      const res = await request(server()).get('/v1/swipe/live').set(viewer.auth).expect(200);
      expect(res.body.can).toMatchObject({ practice: true, schedule: true });
    });
  });
});
