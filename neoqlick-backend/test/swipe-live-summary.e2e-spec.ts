import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveRooms } from './live-rooms-harness.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { Role } from '../src/generated/prisma/client.js';
import { SwipeLiveRepository } from '../src/modules/swipe/swipe-live.repository.js';
import { SwipeLiveService } from '../src/modules/swipe/swipe-live.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The summary a host reads when their Live ends, against a real database: who counts as having
 * come, the matches of the window, the increments, two ends at once, a tally that fails, and the
 * route's 404s. The Lives are started over REST with a fake room API: no socket is opened.
 */

type Member = { id: string; nickname: string; auth: { Authorization: string } };

const pair = (a: string, b: string) => (a < b ? [a, b] : [b, a]) as [string, string];

describe('The summary of an ended Live (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let seq = 0;
  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `sm_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-summary-${seq}-${tag}@neoqlick.test`,
        name: `Summary ${seq}`,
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
    return { id: user.id, nickname, auth: { Authorization: `Bearer ${token}` } };
  }

  async function startLive(host: Member, title = `Summary ${seq}`): Promise<string> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title, audience: 'DECK', consent: true, ackScreenshots: true })
      .expect(201);
    return res.body.id as string;
  }

  const endByHost = (host: Member, id: string) =>
    request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);

  const rowOf = (id: string) => prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } });

  const attend = (
    streamId: string,
    userId: string,
    data: { eventAt?: Date; connected?: boolean; kickedAt?: Date; role?: 'VIEWER' | 'GUEST' },
  ) =>
    prisma.swipeLiveAttendance.create({
      data: { streamId, userId, identity: `v_${randomUUID().slice(0, 16)}`, ...data },
    });

  const make = async (x: string, y: string, createdAt: Date) => {
    const [userAId, userBId] = pair(x, y);
    await prisma.swipeMatch.create({ data: { userAId, userBId, createdAt } });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(liveRooms)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      const ids = users.map((u) => u.id);
      if (ids.length > 0) {
        await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
        await prisma.swipeMatch.deleteMany({ where: { userAId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    }
    await app?.close();
  });

  it('counts the people who really connected and leaves out the host and a ticket nobody used', async () => {
    const host = await makeMember();
    const [unused, reconciled, joined, kicked, guest, hostRow] = await Promise.all([
      makeMember(),
      makeMember(),
      makeMember(),
      makeMember(),
      makeMember(),
      Promise.resolve(host),
    ]);
    const id = await startLive(host);
    await attend(id, unused.id, {});
    await attend(id, reconciled.id, { connected: true });
    await attend(id, joined.id, { eventAt: new Date() });
    // Removed after they came: they came.
    await attend(id, kicked.id, { eventAt: new Date(), kickedAt: new Date() });
    await attend(id, guest.id, { eventAt: new Date(), connected: true, role: 'GUEST' });
    await attend(id, hostRow.id, { eventAt: new Date(), connected: true });

    await endByHost(host, id);
    expect((await rowOf(id)).watchers).toBe(4);
    const summary = await request(server()).get(`/v1/swipe/live/${id}/summary`).set(host.auth);
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      duration: expect.any(Number),
      watchers: 4,
      peakViewers: 0,
      hearts: 0,
      comments: 0,
      newMatches: 0,
    });
    expect(Number.isInteger(summary.body.duration)).toBe(true);
  });

  it('counts the matches of the host made from the start to the end, on either side', async () => {
    const host = await makeMember();
    const others = await Promise.all([makeMember(), makeMember(), makeMember(), makeMember()]);
    const id = await startLive(host);
    const live = await rowOf(id);
    const at = (ms: number) => new Date(live.startedAt.getTime() + ms);
    await make(host.id, others[0]!.id, at(-60_000));
    await make(host.id, others[1]!.id, at(10));
    await make(others[2]!.id, host.id, at(20));
    // Two other people matching during the Live are not the host's.
    await make(others[2]!.id, others[3]!.id, at(30));

    await endByHost(host, id);
    const ended = await rowOf(id);
    expect(ended.newMatches).toBe(2);
    // One made after the end is never counted: the count was written once, at the end.
    await make(host.id, others[3]!.id, new Date(ended.endedAt!.getTime() + 60_000));
    expect((await rowOf(id)).newMatches).toBe(2);
  });

  it('adds the increments of a room whatever the status and never lowers what is stored', async () => {
    const host = await makeMember();
    const id = await startLive(host);
    const live = app.get(SwipeLiveService);
    await live.writeCounts(id, { hearts: 5, comments: 2 });
    // Two processes for a moment: each adds its own part.
    await Promise.all([
      live.writeCounts(id, { hearts: 1, comments: 0 }),
      live.writeCounts(id, { hearts: 0, comments: 4 }),
    ]);
    await endByHost(host, id);
    // The end of a room that was restarted begins at zero and adds to what is there.
    await live.writeCounts(id, { hearts: 3, comments: 1 });
    const row = await rowOf(id);
    expect([row.hearts, row.comments]).toEqual([9, 7]);
  });

  it('writes the counters once when two ends race, and the end itself writes them with the status', async () => {
    const host = await makeMember();
    const id = await startLive(host);
    const repository = app.get(SwipeLiveRepository);
    const write = { status: 'ENDED' as const, now: new Date(), counts: { hearts: 3, comments: 1 } };
    const [first, second] = await Promise.all([
      repository.endLive(id, write),
      repository.endLive(id, write),
    ]);
    expect([first, second].filter((end) => end !== null)).toHaveLength(1);
    const row = await rowOf(id);
    expect([row.status, row.hearts, row.comments]).toEqual(['ENDED', 3, 1]);
  });

  it('still ends a Live whose summary cannot be written, and says the counters were not kept', async () => {
    const host = await makeMember();
    // In letters: one tag in twenty has seven digits in a row and reads as a phone number (a 400).
    const title = `boom ${tag.replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]!)}`;
    const id = await startLive(host, title);
    const repository = app.get(SwipeLiveRepository);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION summary_boom_${tag}() RETURNS trigger AS $$
      BEGIN
        IF NEW.title = '${title}' AND (NEW.watchers <> OLD.watchers OR NEW.hearts <> OLD.hearts OR NEW.new_matches <> OLD.new_matches) THEN
          RAISE EXCEPTION 'summary boom';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER summary_boom_${tag} BEFORE UPDATE ON swipe_live_streams FOR EACH ROW EXECUTE FUNCTION summary_boom_${tag}()`,
    );
    try {
      await attend(id, (await makeMember()).id, { eventAt: new Date() });
      const ended = await repository.endLive(id, {
        status: 'ENDED',
        now: new Date(),
        counts: { hearts: 4, comments: 0 },
      });
      expect(ended).toMatchObject({ id, practice: false, counted: false });
      const row = await rowOf(id);
      expect(row.status).toBe('ENDED');
      expect(row.endedAt).not.toBeNull();
      expect([row.watchers, row.hearts, row.newMatches]).toEqual([0, 0, 0]);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS summary_boom_${tag} ON swipe_live_streams`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS summary_boom_${tag}()`);
    }
  });

  it('is a 404 for anyone else, for a Live still on and for a practice, and a team-ended Live is read by its host', async () => {
    const host = await makeMember();
    const stranger = await makeMember();
    const admin = await makeMember(Role.ADMIN);
    const id = await startLive(host);
    const get = (member: Member, liveId: string) =>
      request(server()).get(`/v1/swipe/live/${liveId}/summary`).set(member.auth);

    expect((await get(host, id)).status).toBe(404);
    await request(server()).post(`/v1/admin/swipe/live/${id}/reviewed`).set(admin.auth).expect(204);
    await request(server())
      .post(`/v1/admin/swipe/live/${id}/end`)
      .set(admin.auth)
      .send({ reason: 'Rule breach' })
      .expect(204);
    expect((await rowOf(id)).status).toBe('ENDED_BY_TEAM');
    expect((await get(host, id)).status).toBe(200);
    expect((await get(stranger, id)).status).toBe(404);
    expect((await get(admin, id)).status).toBe(404);
    expect((await get(host, randomUUID())).status).toBe(404);
    await request(server()).get(`/v1/swipe/live/${id}/summary`).expect(401);

    const practice = await prisma.swipeLiveStream.create({
      data: {
        hostId: stranger.id,
        title: 'Trying',
        audience: 'DECK',
        status: 'PRACTICE',
        sfuRoom: 'trying',
      },
    });
    expect((await get(stranger, practice.id)).status).toBe(404);
    await prisma.swipeLiveStream.delete({ where: { id: practice.id } });
  });

  it('puts the four numbers in the export of the Live', async () => {
    const host = await makeMember();
    const id = await startLive(host);
    await app.get(SwipeLiveService).writeCounts(id, { hearts: 2, comments: 1 });
    await endByHost(host, id);
    const res = await request(server()).get('/v1/auth/me/export').set(host.auth).expect(200);
    expect(res.body.swipe.liveStreams).toEqual([
      expect.objectContaining({ id, watchers: 0, hearts: 2, comments: 1, newMatches: 0 }),
    ]);
  });
});
