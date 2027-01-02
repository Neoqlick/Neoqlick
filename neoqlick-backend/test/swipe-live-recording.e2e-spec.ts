import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_EGRESS, LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { Role } from '../src/generated/prisma/client.js';
import { ActivityService } from '../src/modules/activity/activity.service.js';
import { holdRecordingForReport } from '../src/modules/swipe/swipe-live-recording.repository.js';
import { SwipeLiveRecordingService } from '../src/modules/swipe/swipe-live-recording.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The recordings of Lives against a real database, a fake room API and a fake recorder: which Lives
 * get a row (and which never do), the end that makes the row wait to be joined, the host's archive
 * (list, one, delete, the file with Range), a recording that is held by a report (hidden from the host,
 * opened by the team only through a route that logs first), and the export. The folder is a temporary
 * one. The join of real pieces (made with ffmpeg) is the last test here and also in the unit tests, with a
 * mocked `run`; the file of a READY row elsewhere is a plain file.
 */

const hoisted = vi.hoisted(() => {
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = 'e2e-room-key';
  process.env.LIVEKIT_API_SECRET = 'e2e-room-secret-e2e-room-secret-ok';
  process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
  process.env.SFU_BUDGET_UNITS = '200';
  // Here and not in `beforeAll`: the configuration is read when the module is imported.
  const dir = `${process.env.RUNNER_TEMP ?? process.env.TEMP ?? '/tmp'}/neoqlick-rec-e2e-${process.pid}-${Date.now()}`;
  process.env.LIVE_RECORDINGS_DIR = dir;
  return { dir };
});

type Member = { id: string; nickname: string; email: string; auth: { Authorization: string } };

const GB = 1024 ** 3;
const long = (ago: number) => new Date(Date.now() - ago);
const snapshot = (streamId: string, extra: Record<string, unknown> = {}) => ({
  streamId,
  ...extra,
});
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
// In CI ffmpeg is installed by the workflow: a missing one must fail there, not skip.
const needsFfmpeg = hasFfmpeg || process.env.CI === 'true';
const BYTES = Buffer.from('0123456789abcdefghij');

describe('Recorded Lives (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let seq = 0;
  const dir = join(hoisted.dir);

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
  const left = async (id: string) =>
    (await prisma.swipeLiveRecording.findUnique({ where: { id } })) !== null;
  const read = (id: string) => prisma.swipeLiveRecording.findUniqueOrThrow({ where: { id } });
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
        sfuRoom: 'old',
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
    await mkdir(dir, { recursive: true });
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

    // The team deletes only what is held: a released one is the host's again.
    const file = join(dir, 'final', `${row!.id}.mp4`);
    await request(server())
      .delete(`/v1/admin/swipe/live-recordings/${row!.id}`)
      .set(admin.auth)
      .expect(404);
    expect(existsSync(file)).toBe(true);
    await prisma.swipeLiveRecording.update({
      where: { id: row!.id },
      data: { heldAt: new Date() },
    });
    await request(server())
      .delete(`/v1/admin/swipe/live-recordings/${row!.id}`)
      .set(admin.auth)
      .expect(204);
    expect(await rowOf(live.body.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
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

  // ---- What deletes files and evidence ------------------------------------------------------------

  const service = () => app.get(SwipeLiveRecordingService);
  const exists = (...parts: string[]) => existsSync(join(dir, ...parts));

  /** A row of any state, its Live and (when asked) its folder with one piece in it. */
  async function makeRow(
    host: Member | null,
    data: {
      status?: 'RECORDING' | 'JOINING' | 'READY';
      live?: 'LIVE' | 'ENDED' | 'ENDED_BY_TEAM' | null;
      endedAgo?: number;
      deletedAt?: Date;
      heldAt?: Date;
      expiresAt?: Date;
      folder?: boolean;
      file?: boolean;
    },
  ) {
    const stream =
      data.live === null
        ? { id: randomUUID() }
        : await prisma.swipeLiveStream.create({
            data: {
              hostId: host!.id,
              title: 'Row',
              sfuRoom: 'row',
              audience: 'DECK',
              status: data.live ?? 'ENDED',
              ...(data.live === 'LIVE' ? {} : { endedAt: long(data.endedAgo ?? 0) }),
            },
          });
    const created = await prisma.swipeLiveRecording.create({
      data: {
        streamId: stream.id,
        hostId: host?.id ?? null,
        status: data.status ?? 'READY',
        endedAt: data.status === 'RECORDING' ? null : long(data.endedAgo ?? 0),
        deletedAt: data.deletedAt ?? null,
        heldAt: data.heldAt ?? null,
        expiresAt: data.expiresAt ?? null,
      },
    });
    if (data.folder) {
      await mkdir(join(dir, stream.id), { recursive: true });
      await writeFile(join(dir, stream.id, '1766750400000_00000.ts'), BYTES);
    }
    if (data.file) {
      await mkdir(join(dir, 'final'), { recursive: true });
      await writeFile(join(dir, 'final', `${created.id}.mp4`), BYTES);
    }
    return created;
  }

  /** The sweep, from a clean slate of its once-a-day and once-in-ten-minutes rounds. */
  async function sweepAt(now: Date, skipJoin: string[] = []) {
    const svc = service();
    svc['lastDailyAt'] = 0;
    svc['lastOrphansAt'] = 0;
    for (const id of skipJoin) svc['joinFailed'].set(id, now.getTime());
    await svc.sweep(now);
    await svc['joinRunning'];
  }

  it('the sweep deletes a deleted recording only 30 minutes after its Live ended, and never a held one', async () => {
    const host = await makeMember();
    const early = await makeRow(host, { deletedAt: new Date(), endedAgo: 10 * MIN, file: true });
    const late = await makeRow(host, { deletedAt: new Date(), endedAgo: 31 * MIN, file: true });
    const held = await makeRow(host, {
      deletedAt: new Date(),
      endedAgo: 31 * MIN,
      heldAt: new Date(),
      file: true,
    });
    await sweepAt(new Date());
    expect(await prisma.swipeLiveRecording.findUnique({ where: { id: early.id } })).not.toBeNull();
    expect(exists('final', `${early.id}.mp4`)).toBe(true);
    expect(await prisma.swipeLiveRecording.findUnique({ where: { id: late.id } })).toBeNull();
    expect(exists('final', `${late.id}.mp4`)).toBe(false);
    expect(await prisma.swipeLiveRecording.findUnique({ where: { id: held.id } })).not.toBeNull();
    expect(exists('final', `${held.id}.mp4`)).toBe(true);
  });

  it('the sweep deletes what expired and the joins older than 7 days, and keeps what is held or current', async () => {
    const host = await makeMember();
    const expired = await makeRow(host, { expiresAt: long(MIN), endedAgo: 31 * DAY, file: true });
    const heldExpired = await makeRow(host, {
      expiresAt: long(MIN),
      endedAgo: 31 * DAY,
      heldAt: new Date(),
      file: true,
    });
    const fresh = await makeRow(host, { expiresAt: new Date(Date.now() + DAY), file: true });
    const stuck = await makeRow(host, { status: 'JOINING', endedAgo: 8 * DAY, folder: true });
    const stuckHeld = await makeRow(host, {
      status: 'JOINING',
      endedAgo: 8 * DAY,
      heldAt: new Date(),
      folder: true,
    });
    const recent = await makeRow(host, { status: 'JOINING', endedAgo: 0, folder: true });
    // The join of the old ones is not what is tested here.
    await sweepAt(new Date(), [stuck.id, stuckHeld.id]);
    expect(await left(expired.id)).toBe(false);
    expect(exists('final', `${expired.id}.mp4`)).toBe(false);
    expect(await left(heldExpired.id)).toBe(true);
    expect(exists('final', `${heldExpired.id}.mp4`)).toBe(true);
    expect(await left(fresh.id)).toBe(true);
    expect(await left(stuck.id)).toBe(false);
    expect(exists(stuck.streamId)).toBe(false);
    expect(await left(stuckHeld.id)).toBe(true);
    expect(exists(stuckHeld.streamId)).toBe(true);
    expect(await left(recent.id)).toBe(true);
    expect(exists(recent.streamId)).toBe(true);
  });

  it('the sweep removes an old orphan and leaves a young one, a RECORDING folder and a JOINING one', async () => {
    const host = await makeMember();
    const recording = await makeRow(host, { status: 'RECORDING', live: 'LIVE', folder: true });
    const joining = await makeRow(host, { status: 'JOINING', endedAgo: 0, folder: true });
    const keptRow = await makeRow(host, { file: true, expiresAt: new Date(Date.now() + DAY) });
    const oldOrphan = randomUUID();
    const youngOrphan = randomUUID();
    for (const id of [oldOrphan, youngOrphan]) {
      await mkdir(join(dir, id), { recursive: true });
      await writeFile(join(dir, id, '1766750400000_00000.ts'), BYTES);
    }
    const stale = new Date(Date.now() - 2 * 60 * MIN);
    await utimes(join(dir, oldOrphan), stale, stale);
    const strayFile = join(dir, 'final', `${randomUUID()}.abc.part`);
    await mkdir(join(dir, 'final'), { recursive: true });
    await writeFile(strayFile, BYTES);
    await utimes(strayFile, stale, stale);
    // Everything is old: only its row saves a folder or a file from the sweep.
    for (const path of [
      join(dir, recording.streamId),
      join(dir, joining.streamId),
      join(dir, 'final', `${keptRow.id}.mp4`),
    ]) {
      await utimes(path, stale, stale);
    }
    await sweepAt(new Date());
    expect(exists(oldOrphan)).toBe(false);
    expect(exists(youngOrphan)).toBe(true);
    expect(existsSync(strayFile)).toBe(false);
    expect(exists(recording.streamId, '1766750400000_00000.ts')).toBe(true);
    expect(exists(joining.streamId, '1766750400000_00000.ts')).toBe(true);
    expect(exists('final', `${keptRow.id}.mp4`)).toBe(true);
    await rm(join(dir, youngOrphan), { recursive: true, force: true });
  });

  it('the backstop: a RECORDING row whose Live is over or gone waits to be joined, held when the team ended it', async () => {
    const host = await makeMember();
    const ended = await makeRow(host, { status: 'RECORDING', live: 'ENDED', endedAgo: MIN });
    const byTeam = await makeRow(host, {
      status: 'RECORDING',
      live: 'ENDED_BY_TEAM',
      endedAgo: MIN,
    });
    const gone = await makeRow(host, { status: 'RECORDING', live: null });
    const on = await makeRow(host, { status: 'RECORDING', live: 'LIVE' });
    await sweepAt(new Date(), [ended.id, byTeam.id, gone.id]);
    expect(await read(ended.id)).toMatchObject({ status: 'JOINING', heldAt: null });
    expect((await read(ended.id)).expiresAt).toBeInstanceOf(Date);
    const team = await read(byTeam.id);
    expect(team.status).toBe('JOINING');
    expect(team.heldAt).toBeInstanceOf(Date);
    expect(await read(gone.id)).toMatchObject({ status: 'JOINING' });
    expect(await read(on.id)).toMatchObject({ status: 'RECORDING' });
  });

  it('a report that holds the recording holds it in every state of the row', async () => {
    const host = await makeMember();
    for (const status of ['RECORDING', 'JOINING', 'READY'] as const) {
      const created = await makeRow(host, {
        status,
        live: status === 'RECORDING' ? 'LIVE' : 'ENDED',
      });
      await prisma.$transaction((tx) => holdRecordingForReport(tx, created.streamId, new Date()));
      expect((await rowOf(created.streamId))?.heldAt).toBeInstanceOf(Date);
    }
  });

  const report = (
    host: Member,
    streamId: string,
    status: 'OPEN' | 'DISMISSED' | 'ACTIONED',
    reason: 'ILLEGAL' | 'SPAM' = 'ILLEGAL',
    extra: Record<string, unknown> = {},
  ) =>
    prisma.swipeReport.create({
      data: {
        reportedId: host.id,
        reason,
        status,
        about: 'LIVE',
        liveSnapshot: snapshot(streamId, extra),
      },
    });
  const dismissed = (streamId: string) => service().afterDismissal(snapshot(streamId), new Date());

  describe('dismissing a report', () => {
    it('releases the hold when no serious report of the Live stands, and gives the host 7 days', async () => {
      const host = await makeMember();
      const held = await makeRow(host, {
        heldAt: new Date(),
        expiresAt: new Date(Date.now() + DAY),
      });
      await report(host, held.streamId, 'DISMISSED');
      await report(host, held.streamId, 'OPEN', 'SPAM');
      await report(host, held.streamId, 'OPEN', 'ILLEGAL', { commentId: randomUUID() });
      await dismissed(held.streamId);
      const after = await rowOf(held.streamId);
      expect(after?.heldAt).toBeNull();
      expect((after?.expiresAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(6.9 * DAY);
    });

    it('keeps it while another serious report is open, or was already confirmed', async () => {
      const host = await makeMember();
      for (const status of ['OPEN', 'ACTIONED'] as const) {
        const held = await makeRow(host, { heldAt: new Date() });
        await report(host, held.streamId, 'DISMISSED');
        await report(host, held.streamId, status);
        await dismissed(held.streamId);
        expect((await rowOf(held.streamId))?.heldAt).toBeInstanceOf(Date);
      }
    });

    it('keeps the recording of a Live the team ended', async () => {
      const host = await makeMember();
      const held = await makeRow(host, { heldAt: new Date(), live: 'ENDED_BY_TEAM' });
      await report(host, held.streamId, 'DISMISSED');
      await dismissed(held.streamId);
      expect((await rowOf(held.streamId))?.heldAt).toBeInstanceOf(Date);
    });

    it('never undoes a hold that comes while it counts: the count and the release wait for the lock', async () => {
      const host = await makeMember();
      const held = await makeRow(host, { heldAt: new Date() });
      await report(host, held.streamId, 'DISMISSED');
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => {
        commit = resolve;
      });
      let holding!: () => void;
      const holds = new Promise<void>((resolve) => {
        holding = resolve;
      });
      // A transaction that makes a serious report and holds the recording, and stays open.
      const writing = prisma.$transaction(async (tx) => {
        await tx.swipeReport.create({
          data: {
            reportedId: host.id,
            reason: 'ILLEGAL',
            about: 'LIVE',
            liveSnapshot: snapshot(held.streamId),
          },
        });
        await holdRecordingForReport(tx, held.streamId, new Date());
        holding();
        await gate;
      });
      await holds;
      let finished = false;
      const dismissing = dismissed(held.streamId).then(() => {
        finished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      // Still waiting for the lock: it has neither counted nor released.
      expect(finished).toBe(false);
      commit();
      await writing;
      await dismissing;
      expect((await rowOf(held.streamId))?.heldAt).toBeInstanceOf(Date);
    });
  });

  it('answers 503 and sends no byte when the log of an admin opening cannot be written', async () => {
    const host = await makeMember();
    const admin = await makeMember(Role.ADMIN);
    const held = await makeRow(host, { heldAt: new Date(), file: true });
    const log = vi
      .spyOn(app.get(ActivityService), 'recordRequired')
      .mockRejectedValue(new ServiceUnavailableException('Audit log unavailable'));
    try {
      const res = await request(server())
        .get(`/v1/admin/swipe/live-recordings/${held.id}/video`)
        .set(admin.auth);
      expect(res.status).toBe(503);
      expect(res.headers['content-type']).not.toBe('video/mp4');
      await request(server())
        .delete(`/v1/admin/swipe/live-recordings/${held.id}`)
        .set(admin.auth)
        .expect(503);
      expect(await rowOf(held.streamId)).not.toBeNull();
      expect(exists('final', `${held.id}.mp4`)).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it('only a held recording is the team to delete', async () => {
    const host = await makeMember();
    const admin = await makeMember(Role.ADMIN);
    const plain = await makeRow(host, { file: true });
    await request(server())
      .delete(`/v1/admin/swipe/live-recordings/${plain.id}`)
      .set(admin.auth)
      .expect(404);
    expect(await rowOf(plain.streamId)).not.toBeNull();
  });

  it('five starts at the same time give exactly five recordings', async () => {
    const hosts = await Promise.all(Array.from({ length: 8 }, () => makeMember()));
    const results = await Promise.all(hosts.map((host) => start(host, { record: true })));
    expect(results.map((res) => res.status)).toEqual(Array(8).fill(201));
    expect(results.filter((res) => res.body.record === true)).toHaveLength(5);
    expect(
      await prisma.swipeLiveRecording.count({
        where: { hostId: { in: hosts.map((h) => h.id) }, status: 'RECORDING' },
      }),
    ).toBe(5);
  });

  it('digest and overview count the held recordings as pending', async () => {
    const host = await makeMember();
    const before = await app.get(SwipeRepository).overview(new Date());
    await makeRow(host, { heldAt: new Date() });
    const after = await app.get(SwipeRepository).overview(new Date());
    expect(after.heldRecordings).toBe(before.heldRecordings + 1);
    const digest = await app.get(SwipeRepository).digestCounts();
    expect(digest.find(([label]) => label === 'Held Live recordings')?.[1]).toBe(
      after.heldRecordings,
    );
    expect((await app.get(SwipeRepository).newestPendingAt())?.getTime()).toBeGreaterThan(
      Date.now() - MIN,
    );
  });

  it('lists two recordings by id, newest first, and pages with after', async () => {
    const host = await makeMember();
    const first = await makeRow(host, { expiresAt: new Date(Date.now() + DAY) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await makeRow(host, { expiresAt: new Date(Date.now() + DAY) });
    expect(second.id > first.id).toBe(true);
    const page = await request(server())
      .get('/v1/swipe/live-recordings')
      .set(host.auth)
      .expect(200);
    expect(page.body.items.map((item: { id: string }) => item.id)).toEqual([second.id, first.id]);
    const next = await request(server())
      .get('/v1/swipe/live-recordings')
      .query({ after: second.id })
      .set(host.auth)
      .expect(200);
    expect(next.body.items.map((item: { id: string }) => item.id)).toEqual([first.id]);
  });

  it.skipIf(!needsFfmpeg)(
    'joins the pieces of two recorders into one file, and leaves out the last piece that cannot be read',
    async () => {
      const host = await makeMember();
      const created = await makeRow(host, { status: 'JOINING', endedAgo: MIN });
      const piecesDir = join(dir, created.streamId);
      await mkdir(piecesDir, { recursive: true });
      const make = (prefix: number, seconds: number) => {
        const made = spawnSync(
          'ffmpeg',
          [
            '-v',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            'testsrc=size=160x284:rate=24',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:sample_rate=48000',
            '-t',
            String(seconds),
            '-c:v',
            'libx264',
            '-profile:v',
            'baseline',
            '-pix_fmt',
            'yuv420p',
            '-force_key_frames',
            'expr:gte(t,n_forced*2)',
            '-c:a',
            'aac',
            '-ar',
            '48000',
            '-b:a',
            '96k',
            '-f',
            'segment',
            '-segment_time',
            '2',
            '-segment_format',
            'mpegts',
            join(piecesDir, `${prefix}_%05d.ts`),
          ],
          { encoding: 'utf8' },
        );
        if (made.status !== 0) throw new Error(made.stderr);
      };
      make(1766750400000, 6);
      make(1766750500000, 6);
      const first = (await readdir(piecesDir))
        .filter((n) => n.startsWith('1766750400000_'))
        .toSorted();
      expect(first.length).toBeGreaterThanOrEqual(3);
      // The recorder was killed: its last piece is cut.
      await truncate(join(piecesDir, first.at(-1)!), 100);
      await writeFile(join(piecesDir, 'notes.txt'), 'not a piece');

      expect(await service().join(created)).toBe('ready');

      const file = join(dir, 'final', `${created.id}.mp4`);
      const probe = spawnSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file],
        { encoding: 'utf8' },
      );
      const info = JSON.parse(probe.stdout) as {
        format: { duration: string };
        streams: { codec_type: string }[];
      };
      expect(info.streams.map((st) => st.codec_type).toSorted()).toEqual(['audio', 'video']);
      // 6 s of the second recorder and the readable part of the first (the cut piece is out).
      const seconds = Number(info.format.duration);
      expect(seconds).toBeGreaterThan(7);
      expect(seconds).toBeLessThan(11.5);
      const after = await rowOf(created.streamId);
      expect(after?.status).toBe('READY');
      expect(Number(after?.sizeBytes)).toBe((await stat(file)).size);
      expect(exists(created.streamId)).toBe(false);
      // The file is served with Range through the host's route.
      await request(server())
        .get(`/v1/swipe/live-recordings/${created.id}/video`)
        .set(host.auth)
        .set('Range', 'bytes=0-9')
        .expect(206);
    },
    60_000,
  );
});
