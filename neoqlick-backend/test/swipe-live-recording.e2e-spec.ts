import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_EGRESS, LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { Role } from '../src/generated/prisma/client.js';
import { SwipeLiveRecordingService } from '../src/modules/swipe/swipe-live-recording.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The recordings of Lives against a real database, a fake room API and a fake recorder: which Lives
 * get a row (and which never do), the end that makes the row wait to be joined, the host's archive
 * (list, one, delete, the file with Range), a recording that is held by a report (hidden from the host,
 * opened by the team only through a route that logs first), and the export. The folder is a temporary
 * one. The join of real pieces is in the unit tests; here the file of a READY row is a plain file.
 */

const folder = vi.hoisted(() => {
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = 'e2e-room-key';
  process.env.LIVEKIT_API_SECRET = 'e2e-room-secret-e2e-room-secret-ok';
  process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
  process.env.SFU_BUDGET_UNITS = '200';
  return { dir: '' };
});

type Member = { id: string; nickname: string; email: string; auth: { Authorization: string } };

const GB = 1024 ** 3;
const BYTES = Buffer.from('0123456789abcdefghij');

describe('Recorded Lives (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let seq = 0;
  let dir = '';

  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    updateParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const egress = { startTrackCompositeEgress: vi.fn(), stopEgress: vi.fn(), listEgress: vi.fn() };
  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `rec_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-recording-${seq}-${tag}@neoqlick.test`,
        name: `Recording ${seq}`,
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

  const start = (host: Member, body: Record<string, unknown> = {}) =>
    request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Recorded',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
        sfu: true,
        ...body,
      });
  const rowOf = (streamId: string) => prisma.swipeLiveRecording.findUnique({ where: { streamId } });
  const mineIds = async () =>
    (
      await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      })
    ).map((u) => u.id);

  /** A recording the sweep has already joined: a READY row and a plain file of 20 bytes. */
  async function ready(host: Member, extra: Record<string, unknown> = {}) {
    const live = await prisma.swipeLiveStream.create({
      data: {
        hostId: host.id,
        title: 'Old',
        audience: 'DECK',
        status: 'ENDED',
        endedAt: new Date(),
      },
    });
    const row = await prisma.swipeLiveRecording.create({
      data: {
        streamId: live.id,
        hostId: host.id,
        status: 'READY',
        endedAt: new Date(),
        durationS: 30,
        sizeBytes: BigInt(BYTES.length),
        expiresAt: new Date(Date.now() + 29 * 24 * 3_600_000),
        ...extra,
      },
    });
    await mkdir(join(dir, 'final'), { recursive: true });
    await writeFile(join(dir, 'final', `${row.id}.mp4`), BYTES);
    return row;
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'neoqlick-rec-e2e-'));
    folder.dir = dir;
    process.env.LIVE_RECORDINGS_DIR = dir;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(rooms)
      .overrideProvider(LIVEKIT_EGRESS)
      .useValue(egress)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    // The machine's own disk never decides a test.
    vi.spyOn(app.get(SwipeLiveRecordingService), 'freeBytes').mockResolvedValue(500 * GB);
  });

  beforeEach(async () => {
    const ids = await mineIds();
    await prisma.swipeLiveStream.updateMany({
      where: { hostId: { in: ids }, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await prisma.swipeLiveRecording.deleteMany({ where: { hostId: { in: ids } } });
    await prisma.sfuSeat.deleteMany({});
    for (const fn of [...Object.values(rooms), ...Object.values(egress)]) fn.mockReset();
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
      await prisma.swipeLiveRecording.deleteMany({ where: { hostId: { in: ids } } });
      await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('records nothing for a page that sends no record, or false', async () => {
    const host = await makeMember();
    const res = await start(host).expect(201);
    expect(res.body.record).toBe(false);
    expect(await rowOf(res.body.id)).toBeNull();
    const again = await makeMember();
    const off = await start(again, { record: false }).expect(201);
    expect(await rowOf(off.body.id)).toBeNull();
  });

  it('says what the API can do, and gives a row to a Live that asks for it', async () => {
    const host = await makeMember();
    const list = await request(server()).get('/v1/swipe/live').set(host.auth).expect(200);
    expect(list.body.can).toEqual({ practice: true, schedule: true, record: true });
    const res = await start(host, { record: true }).expect(201);
    expect(res.body).toMatchObject({ record: true, recording: false });
    expect(await rowOf(res.body.id)).toMatchObject({ status: 'RECORDING', hostId: host.id });
  });

  it('never records a practice', async () => {
    const host = await makeMember();
    const res = await start(host, { record: true, practice: true }).expect(201);
    expect(await rowOf(res.body.id)).toBeNull();
    expect(res.body.record).not.toBe(true);
  });

  it('gives a row to a practice that goes on air with record, and to none that does not', async () => {
    const asked = await makeMember();
    const practice = await start(asked, { practice: true }).expect(201);
    await request(server())
      .post(`/v1/swipe/live/${practice.body.id}/go`)
      .set(asked.auth)
      .send({ consent: true, ackScreenshots: true, record: true })
      .expect(200);
    expect(await rowOf(practice.body.id)).toMatchObject({ status: 'RECORDING' });
    const plain = await makeMember();
    const other = await start(plain, { practice: true }).expect(201);
    await request(server())
      .post(`/v1/swipe/live/${other.body.id}/go`)
      .set(plain.auth)
      .send({ consent: true, ackScreenshots: true })
      .expect(200);
    expect(await rowOf(other.body.id)).toBeNull();
  });

  it('starts the sixth Live as not recorded: five at a time at most', async () => {
    const results: boolean[] = [];
    for (let i = 0; i < 6; i += 1) {
      const host = await makeMember();
      const res = await start(host, { record: true }).expect(201);
      results.push(res.body.record as boolean);
    }
    expect(results).toEqual([true, true, true, true, true, false]);
    const list = await request(server())
      .get('/v1/swipe/live')
      .set((await makeMember()).auth)
      .expect(200);
    expect(list.body.can.record).toBe(false);
  });

  it('a Live that ends makes its row wait to be joined, with the expiry, and stops saying recording', async () => {
    const host = await makeMember();
    const res = await start(host, { record: true }).expect(201);
    await prisma.swipeLiveStream.update({ where: { id: res.body.id }, data: { recording: true } });
    await request(server()).post(`/v1/swipe/live/${res.body.id}/end`).set(host.auth).expect(204);
    const row = await rowOf(res.body.id);
    expect(row).toMatchObject({ status: 'JOINING', heldAt: null });
    expect(row?.endedAt).toBeInstanceOf(Date);
    const days = ((row?.expiresAt?.getTime() ?? 0) - (row?.endedAt?.getTime() ?? 0)) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(
      (await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id: res.body.id } })).recording,
    ).toBe(false);
  });

  it('the host reads their archive, one recording and deletes it; the others read 404', async () => {
    const host = await makeMember();
    const stranger = await makeMember();
    const row = await ready(host);
    const list = await request(server())
      .get('/v1/swipe/live-recordings')
      .set(host.auth)
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([row.id]);
    expect(list.body.items[0]).toMatchObject({
      ready: true,
      durationS: 30,
      sizeBytes: BYTES.length,
    });
    await request(server()).get(`/v1/swipe/live-recordings/${row.id}`).set(host.auth).expect(200);
    await request(server())
      .get(`/v1/swipe/live-recordings/${row.id}`)
      .set(stranger.auth)
      .expect(404);
    await request(server())
      .delete(`/v1/swipe/live-recordings/${row.id}`)
      .set(stranger.auth)
      .expect(404);
    await request(server())
      .delete(`/v1/swipe/live-recordings/${row.id}`)
      .set(host.auth)
      .expect(204);
    await request(server()).get(`/v1/swipe/live-recordings/${row.id}`).set(host.auth).expect(404);
    await request(server())
      .get(`/v1/swipe/live-recordings/${row.id}/video`)
      .set(host.auth)
      .expect(404);
    const after = await request(server())
      .get('/v1/swipe/live-recordings')
      .set(host.auth)
      .expect(200);
    expect(after.body.items).toEqual([]);
  });

  it('serves the file with Range: 200, 206, 416, and an attachment on request', async () => {
    const host = await makeMember();
    const row = await ready(host);
    const url = `/v1/swipe/live-recordings/${row.id}/video`;
    const whole = await request(server()).get(url).set(host.auth).expect(200);
    expect(whole.headers).toMatchObject({
      'accept-ranges': 'bytes',
      'content-type': 'video/mp4',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      vary: 'Cookie',
    });
    expect(whole.headers['content-disposition']).toBe('inline');
    const part = await request(server())
      .get(url)
      .set(host.auth)
      .set('Range', 'bytes=2-5')
      .expect(206);
    expect(part.headers['content-range']).toBe(`bytes 2-5/${BYTES.length}`);
    await request(server()).get(url).set(host.auth).set('Range', 'bytes=999-').expect(416);
    const download = await request(server()).get(`${url}?download=1`).set(host.auth).expect(200);
    expect(download.headers['content-disposition']).toMatch(/^attachment/);
    await request(server()).get(url).expect(401);
  });

  it('hides an expired recording and one that is still joining from the file route', async () => {
    const host = await makeMember();
    const old = await ready(host, { expiresAt: new Date(Date.now() - 1000) });
    await request(server())
      .get(`/v1/swipe/live-recordings/${old.id}/video`)
      .set(host.auth)
      .expect(404);
    const joining = await ready(host, { status: 'JOINING' });
    await request(server())
      .get(`/v1/swipe/live-recordings/${joining.id}/video`)
      .set(host.auth)
      .expect(404);
    // Both rows are still there for the team: only the host's reading refuses them.
    expect(await prisma.swipeLiveRecording.count({ where: { hostId: host.id } })).toBe(2);
  });

  it('a report that holds the recording hides it from the host; the team opens it only through the logged route, and releases or deletes it', async () => {
    const host = await makeMember();
    const admin = await makeMember(Role.ADMIN);
    const viewer = await makeMember();
    const live = await start(host, { record: true }).expect(201);
    await request(server())
      .post(`/v1/swipe/live/${live.body.id}/ticket`)
      .set(viewer.auth)
      .expect(200);
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: live.body.id, reason: 'NON_CONSENSUAL' })
      .expect(204);
    const row = await rowOf(live.body.id);
    expect(row?.heldAt).toBeInstanceOf(Date);
    // The Live is over and the join writes the file.
    await prisma.swipeLiveRecording.update({
      where: { id: row!.id },
      data: { status: 'READY', durationS: 5, sizeBytes: BigInt(BYTES.length) },
    });
    await mkdir(join(dir, 'final'), { recursive: true });
    await writeFile(join(dir, 'final', `${row!.id}.mp4`), BYTES);

    await request(server())
      .get(`/v1/swipe/live-recordings/${row!.id}/video`)
      .set(host.auth)
      .expect(404);
    await request(server()).get(`/v1/swipe/live-recordings/${row!.id}`).set(host.auth).expect(404);

    // A member who is not an admin cannot reach the team's routes.
    await request(server()).get('/v1/admin/swipe/live-recordings').set(viewer.auth).expect(403);
    const listed = await request(server())
      .get('/v1/admin/swipe/live-recordings')
      .set(admin.auth)
      .expect(200);
    expect(listed.body.items.map((item: { id: string }) => item.id)).toContain(row!.id);

    const opened = await request(server())
      .get(`/v1/admin/swipe/live-recordings/${row!.id}/video`)
      .set(admin.auth)
      .expect(200);
    expect(opened.body).toBeTruthy();
    const logged = await prisma.activityLog.findMany({
      where: { action: 'swipe.live_recording_opened', targetId: row!.id },
    });
    expect(logged).toHaveLength(1);

    await request(server())
      .post(`/v1/admin/swipe/live-recordings/${row!.id}/release`)
      .set(admin.auth)
      .expect(204);
    const released = await rowOf(live.body.id);
    expect(released?.heldAt).toBeNull();
    const keep = (released?.expiresAt?.getTime() ?? 0) - Date.now();
    expect(keep).toBeGreaterThan(6.9 * 86_400_000);
    await request(server()).get(`/v1/swipe/live-recordings/${row!.id}`).set(host.auth).expect(200);

    await request(server())
      .delete(`/v1/admin/swipe/live-recordings/${row!.id}`)
      .set(admin.auth)
      .expect(204);
    expect(await rowOf(live.body.id)).toBeNull();
  });

  it('the export of an account lists its recordings without the file', async () => {
    const host = await makeMember();
    const row = await ready(host);
    const res = await request(server()).get('/v1/auth/me/export').set(host.auth).expect(200);
    const text = JSON.stringify(res.body);
    expect(res.body.swipe.liveRecordings).toHaveLength(1);
    expect(res.body.swipe.liveRecordings[0]).toMatchObject({
      id: row.id,
      durationS: 30,
      sizeBytes: BYTES.length,
    });
    expect(text).not.toContain(`${row.id}.mp4`);
  });

  it('the deletion of an account hides its recordings at once and takes away their owner', async () => {
    const host = await makeMember();
    const row = await ready(host);
    await prisma.$transaction(async (tx) => {
      const { detachRecordings } =
        await import('../src/modules/swipe/swipe-live-recording.repository.js');
      await detachRecordings(tx, host.id, new Date());
    });
    const after = await prisma.swipeLiveRecording.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.hostId).toBeNull();
    expect(after.deletedAt).toBeInstanceOf(Date);
  });
});
