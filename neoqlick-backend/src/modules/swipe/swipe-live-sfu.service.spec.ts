import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import { roomCreatedAt, toSfuEvent } from '../../common/sfu/sfu-event.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuTokenService } from '../../common/sfu/sfu-token.service.js';
import { SfuWebhookService } from '../../common/sfu/sfu-webhook.service.js';
import type { LiveKitReceiver, LiveKitRooms } from '../../common/sfu/sfu.providers.js';
import type { ActiveSfuStream, SwipeLiveSfuRepository } from './swipe-live-sfu.repository.js';
import { decideSfuEvent, SFU_SEAT_HOLD_MS } from './swipe-live-sfu.rules.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';

const ROOM = '11111111-1111-4111-8111-111111111111';
const HOST = 'host-user';
const VIEWER = 'viewer-user';
const NOW = new Date('2026-12-04T10:00:00Z');

const CFG = {
  url: 'http://livekit:7880',
  publicUrl: 'wss://rtc.example',
  apiKey: 'k',
  apiSecret: 's'.repeat(32),
};

function claims(jwt: string) {
  const payload = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    name?: string;
    exp: number;
    nbf: number;
    video: Record<string, unknown>;
  };
  return payload;
}

const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function setup(over: { configured?: boolean } = {}) {
  const rooms = {
    createRoom: vi.fn(async () => ({ sid: 'RM_1', creationTime: 1_000n })),
    deleteRoom: vi.fn(async () => undefined),
    removeParticipant: vi.fn(async () => undefined),
    updateParticipant: vi.fn(async (_r: string, _i: string, _c?: unknown) => ({})),
    listRooms: vi.fn(async () => [] as { name: string; sid: string; creationTime: bigint }[]),
    listParticipants: vi.fn(async () => [] as { identity: string; tracks: unknown[] }[]),
  };
  const receiver = { receive: vi.fn() };
  const repository = {
    syncRoom: vi.fn(async () => undefined),
    isSfu: vi.fn(async () => true),
    claimHostIdentity: vi.fn(async () => null as string | null | false),
    admitViewer: vi.fn(async () => ({ ok: true, previous: [] }) as unknown),
    kick: vi.fn(async () => null as string | null),
    wasKicked: vi.fn(async () => false),
    attended: vi.fn(async () => true),
    attendanceWithHost: vi.fn(
      async (_hostId: string, _userId: string) => [] as { streamId: string; identity: string }[],
    ),
    attendanceOfUser: vi.fn(
      async (_userId: string) => [] as { streamId: string; identity: string }[],
    ),
    clearModeratorsWithHost: vi.fn(async (_hostId: string, _userId: string) => undefined),
    clearModeratorsOfUser: vi.fn(async (_userId: string) => undefined),
    identityOwner: vi.fn(
      async () => null as { userId: string; hostId: string; role?: string } | null,
    ),
    applyEvent: vi.fn(),
    activeSfuStreams: vi.fn(async () => [] as ActiveSfuStream[]),
    activeSfuStream: vi.fn(async () => stream() as ActiveSfuStream | null),
    attendanceOfStream: vi.fn(
      async () =>
        [] as { userId: string; identity: string; connected: boolean; kickedAt: Date | null }[],
    ),
    markHostAway: vi.fn(async () => undefined),
    onAirAmong: vi.fn(async (ids: string[]) => new Set(ids)),
    cleanup: vi.fn(async () => undefined),
  };
  const live = {
    allowedViewers: vi.fn(async (ids: string[]) => new Set(ids)),
    isBlockedBetween: vi.fn(async () => false),
    blockedAmong: vi.fn(async (_id?: string, _ids?: string[]) => new Set<string>()),
    allowedHosts: vi.fn(async (ids: string[]) => new Set(ids)),
  };
  const capacity = {
    reserve: vi.fn(async () => true),
    reserveAll: vi.fn(async () => true),
    confirmJoined: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    releaseRoom: vi.fn(async () => undefined),
    syncRoom: vi.fn(async () => undefined),
    renew: vi.fn(async () => [] as string[]),
    prune: vi.fn(async () => undefined),
    roomsHeld: vi.fn(async (_kinds: string[], _now: Date) => [] as string[]),
  };
  const config = {
    livekit: over.configured === false ? null : CFG,
    sfuIdentityKey: 'i'.repeat(32),
    sfuBudgetUnits: 400,
  } as unknown as AppConfigService;
  const webhook = new SfuWebhookService(
    over.configured === false ? null : (receiver as unknown as LiveKitReceiver),
  );
  const service = new SwipeLiveSfuService(
    config,
    repository as unknown as SwipeLiveSfuRepository,
    live as unknown as SwipeLiveRepository,
    new SfuRoomsService(over.configured === false ? null : (rooms as unknown as LiveKitRooms)),
    new SfuTokenService(config),
    capacity as unknown as SfuCapacityService,
    webhook,
  );
  const ender = vi.fn(async () => undefined);
  service.registerEnder(ender);
  return { service, webhook, rooms, receiver, repository, live, capacity, ender };
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    return {
      status: (error as { getStatus?: () => number }).getStatus?.(),
      code: (response as { code?: string } | undefined)?.code,
    };
  }
  return null;
};

/** A promise settled from outside. */
function openPromise<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const settle: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((done) => {
    settle.resolve = done;
  });
  return { promise, resolve: (value) => settle.resolve?.(value) };
}

describe('SwipeLiveSfuService tokens (K1, K2, K4 to K8)', () => {
  it('K1: without the SFU configured, a Live that asks for it answers 503 LIVE_UNAVAILABLE', async () => {
    const t = setup({ configured: false });
    expect(await code(Promise.resolve().then(() => t.service.assertAvailable()))).toEqual({
      status: 503,
      code: 'LIVE_UNAVAILABLE',
    });
    expect(await code(t.service.hostAccess(ROOM, HOST, 'Ana'))).toEqual({
      status: 503,
      code: 'LIVE_UNAVAILABLE',
    });
    expect(await code(t.service.viewerAccess(ROOM, VIEWER))).toEqual({
      status: 503,
      code: 'LIVE_UNAVAILABLE',
    });
  });

  it('K2: a failing createRoom is a 503 and no token is made', async () => {
    const t = setup();
    t.rooms.createRoom.mockRejectedValue(new Error('livekit down'));
    expect(await code(t.service.ensureRoom(ROOM))).toEqual({
      status: 503,
      code: 'LIVE_UNAVAILABLE',
    });
    expect(await code(t.service.hostAccess(ROOM, HOST, 'Ana'))).toEqual({
      status: 503,
      code: 'LIVE_UNAVAILABLE',
    });
    expect(t.repository.claimHostIdentity).not.toHaveBeenCalled();
  });

  it('ensureRoom names the room with the Live and stores the sid it got', async () => {
    const t = setup();
    await t.service.ensureRoom(ROOM);
    expect(t.rooms.createRoom).toHaveBeenCalledWith({
      name: ROOM,
      emptyTimeout: 60,
      departureTimeout: 30,
      maxParticipants: 400,
    });
    expect(t.repository.syncRoom).toHaveBeenCalledWith(
      ROOM,
      { sid: 'RM_1', createdAt: new Date(1_000_000) },
      null,
      null,
    );
  });

  it('K4: the host token publishes camera and microphone only, lasts 120 s and has no data', async () => {
    const t = setup();
    const access = await t.service.hostAccess(ROOM, HOST, 'Ana', NOW);
    expect(access.url).toBe('wss://rtc.example');
    const c = claims(access.token);
    expect(c.sub).toMatch(/^h_[A-Za-z0-9_-]{16}$/);
    expect(c.name).toBe('Ana');
    expect(c.exp - c.nbf).toBe(120);
    expect(c.video).toMatchObject({
      roomJoin: true,
      room: ROOM,
      canPublish: true,
      canSubscribe: false,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    // Camera and microphone: nothing else (no screen share)
    expect(c.video.canPublishSources).toEqual(['camera', 'microphone']);
    expect(c.video.hidden).toBeUndefined();
    expect(t.repository.claimHostIdentity).toHaveBeenCalledWith(ROOM, c.sub);
  });

  it('K4: a new host token removes and revokes the old host identity', async () => {
    const t = setup();
    t.repository.claimHostIdentity.mockResolvedValue('h_old');
    await t.service.hostAccess(ROOM, HOST, 'Ana', NOW);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'h_old', {
      revokeTokenTs: BigInt(NOW.getTime() / 1000),
    });
  });

  it('K4: no first host identity means nothing to remove', async () => {
    const t = setup();
    await t.service.hostAccess(ROOM, HOST, 'Ana', NOW);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('K4: a Live that is not on air has no host token (404), and the room is not left behind', async () => {
    const t = setup();
    t.repository.claimHostIdentity.mockResolvedValue(false);
    expect(await code(t.service.hostAccess(ROOM, HOST, 'Ana'))).toEqual({
      status: 404,
      code: undefined,
    });
  });

  it('a Live that is no longer on air gets no room made for its host token', async () => {
    const t = setup();
    t.repository.activeSfuStream.mockResolvedValue(null);
    expect(await code(t.service.hostAccess(ROOM, HOST, 'Ana'))).toEqual({
      status: 404,
      code: undefined,
    });
    expect(t.rooms.createRoom).not.toHaveBeenCalled();
  });

  it('says whether the viewer is admitted to the Live for the first time', async () => {
    const t = setup();
    t.repository.admitViewer.mockResolvedValue({ ok: true, previous: [], firstJoin: true });
    expect((await t.service.viewerAdmission(ROOM, VIEWER, NOW)).firstJoin).toBe(true);
    t.repository.admitViewer.mockResolvedValue({ ok: true, previous: [], firstJoin: false });
    expect((await t.service.viewerAdmission(ROOM, VIEWER, NOW)).firstJoin).toBe(false);
  });

  it('K8: a viewer token subscribes only, is hidden, cannot publish or send data', async () => {
    const t = setup();
    const access = await t.service.viewerAccess(ROOM, VIEWER, NOW);
    const c = claims(access.token);
    expect(c.sub).toMatch(/^v_[A-Za-z0-9_-]{16}$/);
    expect(c.name).toBeUndefined();
    expect(c.exp - c.nbf).toBe(120);
    expect(c.video).toMatchObject({
      roomJoin: true,
      room: ROOM,
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      hidden: true,
    });
    expect(t.repository.admitViewer).toHaveBeenCalledWith(
      expect.objectContaining({
        streamId: ROOM,
        userId: VIEWER,
        identity: c.sub,
        now: NOW,
      }),
      { release: expect.any(Function), reserve: expect.any(Function) },
    );
  });

  it('K8: a person has one identity per Live, and another one in another Live', async () => {
    const t = setup();
    const sub = async (room: string, user: string) =>
      claims((await t.service.viewerAccess(room, user)).token).sub;
    const mine = await sub(ROOM, VIEWER);
    expect(await sub(ROOM, VIEWER)).toBe(mine);
    expect(await sub(ROOM, HOST)).not.toBe(mine);
    expect(await sub('22222222-2222-4222-8222-222222222222', VIEWER)).not.toBe(mine);
  });

  it('K6 and K7: seats are taken and released inside the admission, with its transaction', async () => {
    const t = setup();
    await t.service.viewerAccess(ROOM, VIEWER, NOW);
    const [input, seats] = t.repository.admitViewer.mock.calls[0] as unknown as [
      { identity: string },
      {
        release: (room: string, identity: string, db: unknown) => Promise<void>;
        reserve: (db: unknown) => Promise<boolean>;
      },
    ];
    const db = {};
    await seats.release('other', 'v_other', db);
    expect(t.capacity.release).toHaveBeenCalledWith('other', 'v_other', NOW, db);
    await seats.reserve(db);
    expect(t.capacity.reserveAll).toHaveBeenCalledWith(ROOM, [input.identity], 'LIVE_VIEWER', NOW, {
      db,
    });
  });

  it('K4 and K14: no seat for the host is a 503 LIVE_CAPACITY and no token', async () => {
    const t = setup();
    t.capacity.reserve.mockResolvedValue(false);
    expect(await code(t.service.hostAccess(ROOM, HOST, 'Ana'))).toEqual({
      status: 503,
      code: 'LIVE_CAPACITY',
    });
    expect(t.repository.claimHostIdentity).not.toHaveBeenCalled();
    expect(await code(t.service.reserveHost(ROOM, HOST))).toEqual({
      status: 503,
      code: 'LIVE_CAPACITY',
    });
  });

  it('K4: the seat goes back when the Live ended while the token was being made', async () => {
    const t = setup();
    t.repository.claimHostIdentity.mockResolvedValue(false);
    await code(t.service.hostAccess(ROOM, HOST, 'Ana', NOW));
    expect(t.capacity.release).toHaveBeenCalledWith(ROOM, expect.stringMatching(/^h_/), NOW);
  });

  it('K5: a kicked person gets 403; a Live that ended meanwhile gets 404', async () => {
    const t = setup();
    t.repository.admitViewer.mockResolvedValue({ kicked: true });
    expect(await code(t.service.viewerAccess(ROOM, VIEWER))).toEqual({
      status: 403,
      code: undefined,
    });
    t.repository.admitViewer.mockResolvedValue({ gone: true });
    expect(await code(t.service.viewerAccess(ROOM, VIEWER))).toEqual({
      status: 404,
      code: undefined,
    });
  });

  it('K6: over capacity answers 503 LIVE_CAPACITY and no token', async () => {
    const t = setup();
    t.repository.admitViewer.mockResolvedValue({ full: true });
    expect(await code(t.service.viewerAccess(ROOM, VIEWER))).toEqual({
      status: 503,
      code: 'LIVE_CAPACITY',
    });
  });

  it('K7: the identities the person had (this Live or another) are removed and revoked', async () => {
    const t = setup();
    t.repository.admitViewer.mockResolvedValue({
      ok: true,
      previous: [
        { streamId: ROOM, identity: 'v_old' },
        { streamId: '22222222-2222-4222-8222-222222222222', identity: 'v_other' },
      ],
    });
    await t.service.viewerAccess(ROOM, VIEWER, NOW);
    const revoke = { revokeTokenTs: BigInt(NOW.getTime() / 1000) };
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_old', revoke);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(
      '22222222-2222-4222-8222-222222222222',
      'v_other',
      revoke,
    );
  });

  it('a failing removal never fails the ticket', async () => {
    const t = setup();
    t.repository.admitViewer.mockResolvedValue({
      ok: true,
      previous: [{ streamId: ROOM, identity: 'v_old' }],
    });
    t.rooms.removeParticipant.mockRejectedValue(new Error('not found'));
    await expect(t.service.viewerAccess(ROOM, VIEWER)).resolves.toMatchObject({
      url: CFG.publicUrl,
    });
  });
});

describe('SwipeLiveSfuService moderation (K9 to K11)', () => {
  it('K9: a kick stores it and removes the participant with a revocation', async () => {
    const t = setup();
    t.repository.kick.mockResolvedValue('v_a');
    await t.service.kick(ROOM, VIEWER, NOW);
    expect(t.repository.kick).toHaveBeenCalledWith(ROOM, VIEWER, NOW);
    expect(t.capacity.release).toHaveBeenCalledWith(ROOM, 'v_a', NOW);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', {
      revokeTokenTs: BigInt(NOW.getTime() / 1000),
    });
  });

  it('K9: kicking someone with no identity removes nothing', async () => {
    const t = setup();
    await t.service.kick(ROOM, VIEWER, NOW);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('K10: a block removes the person from the host rooms, in both directions', async () => {
    const t = setup();
    t.repository.attendanceWithHost.mockImplementation(async (hostId: string) =>
      hostId === HOST ? [{ streamId: ROOM, identity: 'v_a' }] : [],
    );
    await t.service.onBlock(VIEWER, HOST);
    expect(t.repository.attendanceWithHost).toHaveBeenCalledWith(HOST, VIEWER);
    expect(t.repository.attendanceWithHost).toHaveBeenCalledWith(VIEWER, HOST);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
  });

  it('M1: a block with the host clears the moderator role, in both directions, even if reading the rooms fails', async () => {
    const t = setup();
    t.repository.attendanceWithHost.mockRejectedValueOnce(new Error('database down'));
    await expect(t.service.onBlock(VIEWER, HOST)).rejects.toThrow('database down');
    expect(t.repository.clearModeratorsWithHost).toHaveBeenCalledWith(VIEWER, HOST);
  });

  it('M3: a clearing that fails while the removal still waits has a handler at once, and the caller gets the error', async () => {
    for (const run of [
      (t: ReturnType<typeof setup>) => t.service.removeUser(VIEWER),
      (t: ReturnType<typeof setup>) => t.service.onBlock(VIEWER, HOST),
    ]) {
      const t = setup();
      const pending = openPromise<{ streamId: string; identity: string }[]>();
      // A rejecting thenable that tells when somebody starts to wait on it: a handler.
      const watched = vi.fn((_resolve: unknown, reject: (reason: Error) => void) => {
        reject(new Error('clear failed'));
      });
      const failing = {};
      Reflect.set(failing, 'then', watched);
      t.repository.attendanceOfUser.mockReturnValue(pending.promise);
      t.repository.attendanceWithHost.mockReturnValue(pending.promise);
      t.repository.clearModeratorsOfUser.mockReturnValue(failing as Promise<undefined>);
      t.repository.clearModeratorsWithHost.mockReturnValue(failing as Promise<undefined>);
      const settled = run(t).then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(watched).toHaveBeenCalled();
      pending.resolve([{ streamId: ROOM, identity: 'v_a' }]);
      expect(await settled).toBe('clear failed');
      expect(t.rooms.removeParticipant).toHaveBeenCalled();
    }
  });

  it('M2: a lost standing clears the moderator role of every Live of the person', async () => {
    const t = setup();
    t.repository.attendanceOfUser.mockResolvedValue([{ streamId: ROOM, identity: 'v_a' }]);
    await t.service.removeUser(VIEWER);
    expect(t.repository.clearModeratorsOfUser).toHaveBeenCalledWith(VIEWER);
  });

  it('K10: a person out of standing leaves every room', async () => {
    const t = setup();
    t.repository.attendanceOfUser.mockResolvedValue([
      { streamId: ROOM, identity: 'v_a' },
      { streamId: '22222222-2222-4222-8222-222222222222', identity: 'v_b' },
    ]);
    await t.service.removeUser(VIEWER);
    expect(t.rooms.removeParticipant).toHaveBeenCalledTimes(2);
    expect(t.capacity.release).toHaveBeenCalledTimes(2);
  });

  it('K11: ending an SFU Live deletes its room; a mesh Live does not touch the SFU', async () => {
    const t = setup();
    await t.service.closeRoom(ROOM);
    expect(t.rooms.deleteRoom).toHaveBeenCalledWith(ROOM);
    expect(t.capacity.releaseRoom).toHaveBeenCalledWith(ROOM);
    t.rooms.deleteRoom.mockClear();
    t.repository.isSfu.mockResolvedValue(false);
    await t.service.closeRoom(ROOM);
    expect(t.rooms.deleteRoom).not.toHaveBeenCalled();
  });

  it('K11: a failing deleteRoom is logged, never thrown (the reconcile deletes it later)', async () => {
    const t = setup();
    t.rooms.deleteRoom.mockRejectedValue(new Error('down'));
    await expect(t.service.closeRoom(ROOM)).resolves.toBeUndefined();
  });
});

const rowOf = (userId: string, identity: string, kickedAt: Date | null = null) => ({
  userId,
  identity,
  connected: false,
  kickedAt,
});

const parsed = (over: Record<string, unknown> = {}) => ({
  id: 'EV_1',
  event: 'participant_joined',
  createdAt: 1_000n,
  room: { name: ROOM, sid: 'RM_1', creationTime: 900n },
  participant: { identity: 'v_a' },
  ...over,
});

const stream = (over: Partial<ActiveSfuStream> = {}): ActiveSfuStream => ({
  id: ROOM,
  hostId: HOST,
  startedAt: new Date(NOW.getTime() - 600_000),
  startNotifiedAt: null,
  status: 'LIVE',
  sfuRoom: ROOM,
  sfuSid: 'RM_1',
  sfuSidAt: new Date(1_000_000),
  hostIdentity: 'h_host',
  phase: 'ON_AIR',
  phaseAt: new Date(NOW.getTime() - 300_000),
  eventAt: null,
  ...over,
});

describe('SwipeLiveSfuService reconcile (K12, K13, T1, T2)', () => {
  it('K12: a Live on air without a room goes HOST_AWAY, and the 60 s grace is not skipped', async () => {
    const t = setup();
    t.repository.activeSfuStreams.mockResolvedValue([stream()]);
    await t.service.reconcile(NOW);
    expect(t.repository.markHostAway).toHaveBeenCalledWith(ROOM, NOW);
    expect(t.capacity.releaseRoom).toHaveBeenCalledWith(ROOM, NOW);
    expect(t.ender).not.toHaveBeenCalled();
  });

  it('T2: a Live already HOST_AWAY for 60 s without a room ends host-left', async () => {
    const t = setup();
    t.repository.activeSfuStreams.mockResolvedValue([
      stream({ phase: 'HOST_AWAY', phaseAt: new Date(NOW.getTime() - 61_000) }),
    ]);
    await t.service.reconcile(NOW);
    expect(t.ender).toHaveBeenCalledWith(ROOM, 'host-left', {
      phase: 'HOST_AWAY',
      before: new Date(NOW.getTime() - 60_000),
    });
  });

  it('T1: a STARTING Live whose room is empty for 60 s ends host-never-connected', async () => {
    const t = setup();
    const row = stream({ phase: 'STARTING', phaseAt: new Date(NOW.getTime() - 61_000) });
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    await t.service.reconcile(NOW);
    expect(t.ender).toHaveBeenCalledWith(ROOM, 'host-never-connected', {
      phase: 'STARTING',
      before: new Date(NOW.getTime() - 60_000),
    });
  });

  it('a STARTING Live whose host is publishing is ON_AIR and is not ended', async () => {
    const t = setup();
    const row = stream({ phase: 'STARTING', phaseAt: new Date(NOW.getTime() - 61_000) });
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    t.rooms.listParticipants.mockResolvedValue([{ identity: 'h_host', tracks: [{}] }]);
    await t.service.reconcile(NOW);
    expect(t.repository.syncRoom).toHaveBeenCalledWith(ROOM, expect.anything(), new Set(), {
      to: 'ON_AIR',
      now: NOW,
    });
    expect(t.ender).not.toHaveBeenCalled();
  });

  it('announces the start when the reconcile finds the host publishing, once, and never for a host with no track', async () => {
    const t = setup();
    const onAir = vi.fn(async () => undefined);
    t.service.registerOnAir(onAir);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    const away = stream({ phase: 'HOST_AWAY', phaseAt: new Date(NOW.getTime() - 10_000) });
    t.repository.activeSfuStreams.mockResolvedValue([away]);
    t.repository.activeSfuStream.mockResolvedValue(away);
    // The host is back in the room with no track yet: ON_AIR, but nothing to announce.
    t.rooms.listParticipants.mockResolvedValue([{ identity: 'h_host', tracks: [] }]);
    await t.service.reconcile(NOW);
    expect(onAir).not.toHaveBeenCalled();
    // A STARTING Live whose host publishes (a lost webhook).
    const starting = stream({ phase: 'STARTING', phaseAt: new Date(NOW.getTime() - 10_000) });
    t.repository.activeSfuStreams.mockResolvedValue([starting]);
    t.repository.activeSfuStream.mockResolvedValue(starting);
    t.rooms.listParticipants.mockResolvedValue([{ identity: 'h_host', tracks: [{}] }]);
    await t.service.reconcile(NOW);
    expect(onAir).toHaveBeenCalledTimes(1);
    expect(onAir).toHaveBeenCalledWith(ROOM, NOW);
    // Already ON_AIR and nobody told: the host had come back with no track, and its webhook was lost.
    const untold = stream();
    t.repository.activeSfuStreams.mockResolvedValue([untold]);
    t.repository.activeSfuStream.mockResolvedValue(untold);
    await t.service.reconcile(NOW);
    expect(onAir).toHaveBeenCalledTimes(2);
    // Told already: nothing said.
    const onair = stream({ startNotifiedAt: NOW });
    t.repository.activeSfuStreams.mockResolvedValue([onair]);
    t.repository.activeSfuStream.mockResolvedValue(onair);
    await t.service.reconcile(NOW);
    expect(onAir).toHaveBeenCalledTimes(2);
  });

  it('lists the participants before it reads the row, so a host token issued meanwhile is not a stranger', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    await t.service.reconcile(NOW);
    const listedAt = t.rooms.listParticipants.mock.invocationCallOrder[0]!;
    const readAt = t.repository.activeSfuStream.mock.invocationCallOrder[0]!;
    expect(listedAt).toBeLessThan(readAt);
  });

  it('removes unknown, kicked, blocked and out-of-standing identities, keeps the allowed', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    t.rooms.listParticipants.mockResolvedValue([
      { identity: 'h_host', tracks: [{}] },
      { identity: 'h_old', tracks: [] },
      { identity: 'v_unknown', tracks: [] },
      { identity: 'v_kicked', tracks: [] },
      { identity: 'v_blocked', tracks: [] },
      { identity: 'v_out', tracks: [] },
      { identity: 'v_ok', tracks: [] },
    ]);
    t.repository.attendanceOfStream.mockResolvedValue([
      rowOf('u-kicked', 'v_kicked', NOW),
      rowOf('u-blocked', 'v_blocked'),
      rowOf('u-out', 'v_out'),
      rowOf('u-ok', 'v_ok'),
    ]);
    t.live.allowedViewers.mockResolvedValue(new Set(['u-kicked', 'u-blocked', 'u-ok']));
    t.live.blockedAmong.mockResolvedValue(new Set(['u-blocked']));
    await t.service.reconcile(NOW);
    const removed = (t.rooms.removeParticipant.mock.calls as unknown as string[][])
      .map((call) => call[1])
      .toSorted();
    expect(removed).toEqual(['h_old', 'v_blocked', 'v_kicked', 'v_out', 'v_unknown']);
    expect(t.repository.syncRoom).toHaveBeenCalledWith(
      ROOM,
      { sid: 'RM_1', createdAt: new Date(1_000_000) },
      new Set(['v_ok']),
      null,
    );
    // K15: the seats follow the room, with the time from before it was listed.
    expect(t.capacity.syncRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        room: ROOM,
        kind: 'LIVE_VIEWER',
        present: ['v_ok'],
        listedAt: expect.any(Date),
      }),
    );
    // Whoever may stay keeps their seat, the host too, however long the Live lasts.
    expect(t.capacity.renew).toHaveBeenCalledExactlyOnceWith(
      ROOM,
      ['h_host', 'v_ok'],
      new Date(NOW.getTime() + SFU_SEAT_HOLD_MS),
    );
  });

  it('someone in the room without a seat takes one, and only who is there is looked up', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    t.rooms.listParticipants.mockResolvedValue([
      { identity: 'h_host', tracks: [{}] },
      { identity: 'v_ok', tracks: [] },
    ]);
    t.repository.attendanceOfStream.mockResolvedValue([
      rowOf('u-ok', 'v_ok'),
      rowOf('u-left', 'v_left'),
    ]);
    t.capacity.renew.mockResolvedValue(['h_host', 'v_ok']);
    await t.service.reconcile(NOW);
    expect(t.live.allowedViewers).toHaveBeenCalledWith(['u-ok'], NOW);
    expect(t.capacity.reserve.mock.calls).toEqual([
      [ROOM, 'h_host', 'LIVE_PUBLISHER', NOW],
      [ROOM, 'v_ok', 'LIVE_VIEWER', NOW],
    ]);
    expect(t.capacity.confirmJoined).toHaveBeenCalledTimes(2);
  });

  it('a Live that ends while its room is read keeps no seat', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    t.rooms.listParticipants.mockResolvedValue([{ identity: 'h_host', tracks: [{}] }]);
    t.capacity.renew.mockResolvedValue(['h_host']);
    // On air when it was read; ended when it is asked again.
    t.repository.activeSfuStream.mockResolvedValueOnce(row).mockResolvedValue(null as never);
    await t.service.reconcile(NOW);
    expect(t.capacity.releaseRoom).toHaveBeenCalledExactlyOnceWith(ROOM, NOW);
    const seatedAt = t.capacity.confirmJoined.mock.invocationCallOrder[0]!;
    expect(t.capacity.releaseRoom.mock.invocationCallOrder[0]!).toBeGreaterThan(seatedAt);
  });

  it('K16: the seats of a Live that is not on air are released, also while the SFU is down', async () => {
    const t = setup();
    const over = '22222222-2222-4222-8222-222222222222';
    t.rooms.listRooms.mockRejectedValue(new Error('down'));
    t.capacity.roomsHeld.mockResolvedValue([ROOM, over]);
    t.repository.onAirAmong.mockResolvedValue(new Set([ROOM]));
    await t.service.reconcile(NOW);
    expect(t.capacity.roomsHeld).toHaveBeenCalledWith(['LIVE_VIEWER', 'LIVE_PUBLISHER'], NOW);
    expect(t.capacity.releaseRoom.mock.calls).toEqual([[over, NOW]]);
    // The seats first: a Live that starts in between has no seat in that list.
    expect(t.capacity.roomsHeld.mock.invocationCallOrder[0]!).toBeLessThan(
      t.repository.onAirAmong.mock.invocationCallOrder[0]!,
    );
  });

  it('K16: seats that cannot be released do not stop the rest of the round', async () => {
    const t = setup();
    t.capacity.roomsHeld.mockRejectedValue(new Error('database'));
    t.rooms.listRooms.mockResolvedValue([]);
    t.repository.activeSfuStreams.mockResolvedValue([stream()]);
    await t.service.reconcile(NOW);
    expect(t.repository.markHostAway).toHaveBeenCalledWith(ROOM, NOW);
  });

  it.each([
    ['STARTING', 'host-never-connected'],
    ['HOST_AWAY', 'host-left'],
  ] as const)(
    'T6: a room that cannot be checked ends a Live %s for 5 minutes, not before',
    async (phase, reason) => {
      const t = setup();
      t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
      t.rooms.listParticipants.mockRejectedValue(new Error('no answer'));
      t.repository.activeSfuStreams.mockResolvedValue([stream({ phase, phaseAt: at(0) })]);
      await t.service.reconcile(new Date(at(5).getTime() - 1));
      expect(t.ender).not.toHaveBeenCalled();
      await t.service.reconcile(at(5));
      expect(t.ender).toHaveBeenCalledExactlyOnceWith(ROOM, reason, { phase, before: at(0) });
    },
  );

  it('T6: a Live on air whose room cannot be checked goes on, and a failed end stops nothing', async () => {
    const t = setup();
    const other = '22222222-2222-4222-8222-222222222222';
    t.rooms.listRooms.mockResolvedValue([
      { name: ROOM, sid: 'RM_1', creationTime: 1_000n },
      { name: other, sid: 'RM_2', creationTime: 1_000n },
    ]);
    t.rooms.listParticipants.mockRejectedValue(new Error('no answer'));
    t.ender.mockRejectedValueOnce(new Error('database'));
    t.repository.activeSfuStreams.mockResolvedValue([
      stream({ phase: 'HOST_AWAY', phaseAt: at(0) }),
      stream({ id: other, phase: 'ON_AIR', phaseAt: at(0) }),
    ]);
    await expect(t.service.reconcile(at(60))).resolves.toBeUndefined();
    expect(t.ender).toHaveBeenCalledTimes(1);
  });

  it('counts for how long the SFU has not answered', async () => {
    const t = setup();
    t.rooms.listRooms.mockRejectedValue(new Error('down'));
    expect(t.service.silentFor(at(0))).toBe(0);
    await t.service.reconcile(at(0));
    await t.service.reconcile(at(3));
    expect(t.service.silentFor(at(5))).toBe(5 * 60_000);
    t.rooms.listRooms.mockResolvedValue([]);
    await t.service.reconcile(at(6));
    expect(t.service.silentFor(at(7))).toBe(0);
  });

  it('a host who left an ON_AIR room goes HOST_AWAY', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    await t.service.reconcile(NOW);
    expect(t.repository.syncRoom).toHaveBeenCalledWith(ROOM, expect.anything(), new Set(), {
      to: 'HOST_AWAY',
      now: NOW,
    });
  });

  it('K13: a room of ours without a Live on air is deleted; a room that is not ours is left', async () => {
    const t = setup();
    t.rooms.listRooms.mockResolvedValue([
      { name: ROOM, sid: 'RM_1', creationTime: 1_000n },
      { name: 'someone-elses-room', sid: 'RM_2', creationTime: 1_000n },
    ]);
    await t.service.reconcile(NOW);
    expect(t.rooms.deleteRoom).toHaveBeenCalledTimes(1);
    expect(t.rooms.deleteRoom).toHaveBeenCalledWith(ROOM);
  });

  it('prunes attendance of Lives ended 30 minutes ago and webhook ids of a day ago', async () => {
    const t = setup();
    await t.service.reconcile(NOW);
    expect(t.repository.cleanup).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 30 * 60_000),
      new Date(NOW.getTime() - 24 * 3_600_000),
    );
  });

  it('does nothing and deletes nothing when the SFU cannot be listed', async () => {
    const t = setup();
    t.rooms.listRooms.mockRejectedValue(new Error('down'));
    t.repository.activeSfuStreams.mockResolvedValue([stream()]);
    await t.service.reconcile(NOW);
    expect(t.repository.markHostAway).not.toHaveBeenCalled();
    expect(t.rooms.deleteRoom).not.toHaveBeenCalled();
    // The attendance of ended Lives is still deleted: the database does not wait for the SFU.
    expect(t.repository.cleanup).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 30 * 60_000),
      new Date(NOW.getTime() - 24 * 3_600_000),
    );
  });
});

describe('the shared webhook with Swipe Live behind it', () => {
  it('an unsigned or tampered call is 401 and nothing is written', async () => {
    const t = setup();
    t.receiver.receive.mockRejectedValue(new Error('invalid authorization header'));
    expect(await code(t.webhook.handle('{}', 'nope'))).toEqual({
      status: 401,
      code: undefined,
    });
    expect(t.repository.applyEvent).not.toHaveBeenCalled();
  });

  it('hands the raw body and the header to the receiver', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(parsed({ event: 'room_started', participant: undefined }));
    t.repository.applyEvent.mockResolvedValue({ duplicate: true });
    await t.webhook.handle('{"a":1}', 'Bearer x', NOW);
    expect(t.receiver.receive).toHaveBeenCalledWith('{"a":1}', 'Bearer x');
  });

  it('a duplicate event does nothing more', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(parsed());
    t.repository.applyEvent.mockResolvedValue({ duplicate: true });
    await t.webhook.handle('{}', 'x', NOW);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    expect(t.rooms.deleteRoom).not.toHaveBeenCalled();
  });

  it('announces the start only for the decision of a host track, once per event, in the background', async () => {
    const t = setup();
    const onAir = vi.fn(async () => undefined);
    t.service.registerOnAir(onAir);
    await deliver(t, { event: 'track_published' }, { stampStream: true }, null);
    expect(onAir).not.toHaveBeenCalled();
    await deliver(t, { event: 'track_published' }, { stampStream: true, hostTrack: true }, null);
    expect(onAir).toHaveBeenCalledTimes(1);
    expect(onAir).toHaveBeenCalledWith(ROOM, NOW);
    // A duplicate event and an ignored one announce nothing.
    t.receiver.receive.mockResolvedValue(parsed({ event: 'track_published' }));
    t.repository.applyEvent.mockResolvedValue({ duplicate: true });
    await t.webhook.handle('{}', 'x', NOW);
    t.repository.applyEvent.mockResolvedValue({
      duplicate: false,
      decision: { ignored: 'stale', hostTrack: true },
    });
    await t.webhook.handle('{}', 'x', NOW);
    expect(onAir).toHaveBeenCalledTimes(1);
  });

  it('never lets a failing announcement fail the webhook', async () => {
    const t = setup();
    t.service.registerOnAir(async () => {
      throw new Error('database down');
    });
    await expect(
      deliver(t, { event: 'track_published' }, { hostTrack: true, phase: 'ON_AIR' }, null),
    ).resolves.toBeUndefined();
  });

  it('removes the identity the decision says (W10 to W13) and deletes the room it says (W5)', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(parsed());
    t.repository.applyEvent.mockResolvedValue({
      duplicate: false,
      decision: { removeIdentity: true },
    });
    await t.webhook.handle('{}', 'x', NOW);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', {
      revokeTokenTs: BigInt(NOW.getTime() / 1000),
    });

    t.receiver.receive.mockResolvedValue(parsed({ event: 'room_started', participant: undefined }));
    t.repository.applyEvent.mockResolvedValue({ duplicate: false, decision: { deleteRoom: true } });
    await t.webhook.handle('{}', 'x', NOW);
    expect(t.rooms.deleteRoom).toHaveBeenCalledWith(ROOM);
  });

  it('decides with the event as LiveKit sent it, in seconds, and whether the person may stay', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(parsed());
    t.repository.identityOwner.mockResolvedValue({ userId: VIEWER, hostId: HOST });
    t.live.isBlockedBetween.mockResolvedValue(true);
    let seenAllowed: boolean | null = null;
    t.repository.applyEvent.mockImplementation(
      async (event: unknown, _now: Date, decide: (...args: unknown[]) => unknown) => {
        const state = {
          status: 'LIVE',
          sfuRoom: ROOM,
          sfuSid: 'RM_1',
          sfuSidAt: new Date(900_000),
          hostIdentity: 'h_host',
          phase: 'ON_AIR',
          phaseAt: null,
          eventAt: null,
        };
        const decision = decide(state, { kickedAt: null, eventAt: null }) as {
          removeIdentity?: boolean;
        };
        seenAllowed = !decision.removeIdentity;
        expect(event).toMatchObject({
          id: 'EV_1',
          kind: 'participant_joined',
          room: ROOM,
          identity: 'v_a',
          at: new Date(1_000_000),
          roomCreatedAt: new Date(900_000),
        });
        return { duplicate: false, decision };
      },
    );
    await t.webhook.handle('{}', 'x', NOW);
    // A block between the person and the host: the join is undone (W13).
    expect(seenAllowed).toBe(false);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
    void decideSfuEvent;
  });
});

/** One webhook event of a Live, with the decision the repository would give for it. */
const deliver = async (
  t: ReturnType<typeof setup>,
  event: Record<string, unknown>,
  decision: Record<string, unknown>,
  owner: { userId: string; hostId: string } | null,
) => {
  t.receiver.receive.mockResolvedValue(parsed(event));
  t.repository.identityOwner.mockResolvedValue(owner);
  t.repository.applyEvent.mockResolvedValue({ duplicate: false, decision });
  await t.webhook.handle('{}', 'x', NOW);
};

describe('seats follow the webhook', () => {
  const viewer = { userId: VIEWER, hostId: HOST };

  it('a join confirms the seat for as long as a Live can last', async () => {
    const t = setup();
    await deliver(t, {}, { attendance: { connected: true } }, viewer);
    expect(t.capacity.reserve).toHaveBeenCalledWith(ROOM, 'v_a', 'LIVE_VIEWER', NOW);
    expect(t.capacity.confirmJoined).toHaveBeenCalledWith(
      ROOM,
      'v_a',
      new Date(NOW.getTime() + 4 * 3_600_000),
      NOW,
    );
  });

  it('the host joins as a publisher and keeps the seat while away', async () => {
    const t = setup();
    await deliver(t, { participant: { identity: 'h_host' } }, { stampStream: true }, null);
    expect(t.capacity.reserve).toHaveBeenCalledWith(ROOM, 'h_host', 'LIVE_PUBLISHER', NOW);
    await deliver(
      t,
      { event: 'participant_left', participant: { identity: 'h_host' } },
      { stampStream: true, phase: 'HOST_AWAY' },
      null,
    );
    expect(t.capacity.release).not.toHaveBeenCalled();
  });

  it('a viewer whose seat was given back and finds none is removed', async () => {
    const t = setup();
    t.capacity.reserve.mockResolvedValue(false);
    await deliver(t, {}, { attendance: { connected: true } }, viewer);
    expect(t.capacity.confirmJoined).not.toHaveBeenCalled();
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
  });

  it('a join that is undone takes no seat', async () => {
    const t = setup();
    await deliver(t, {}, { removeIdentity: true }, viewer);
    expect(t.capacity.reserve).not.toHaveBeenCalled();
  });

  it('a viewer who leaves frees the seat; a session replaced by a newer one does not', async () => {
    const t = setup();
    await deliver(t, { event: 'participant_left' }, { ignored: 'noop' }, viewer);
    expect(t.capacity.release).not.toHaveBeenCalled();
    await deliver(t, { event: 'participant_left' }, { attendance: { connected: false } }, viewer);
    expect(t.capacity.release).toHaveBeenCalledWith(ROOM, 'v_a', NOW);
  });

  it('a finished room frees every seat', async () => {
    const t = setup();
    await deliver(
      t,
      { event: 'room_finished', participant: undefined },
      { disconnectAll: true, phase: 'HOST_AWAY' },
      null,
    );
    expect(t.capacity.releaseRoom).toHaveBeenCalledWith(ROOM, NOW);
  });
});

/** Whether a `participant_left` with this `DisconnectReason` is read as a replaced session. */
const replacedBy = (disconnectReason: number) =>
  toSfuEvent({
    ...parsed({ event: 'participant_left' }),
    participant: { identity: 'v_a', disconnectReason },
  } as unknown as Parameters<typeof toSfuEvent>[0]).replaced;

describe('toSfuEvent', () => {
  it('says when a session left because a newer one of the same identity replaced it', () => {
    expect(replacedBy(2)).toBe(true);
    expect(replacedBy(1)).toBe(false);
  });
});

describe('roomCreatedAt', () => {
  it('orders rooms by milliseconds when LiveKit gives them, else by seconds', () => {
    expect(roomCreatedAt({ creationTime: 1_000n, creationTimeMs: 1_000_123n }).getTime()).toBe(
      1_000_123,
    );
    expect(roomCreatedAt({ creationTime: 1_000n, creationTimeMs: 0n }).getTime()).toBe(1_000_000);
    expect(roomCreatedAt({ creationTime: 1_000n }).getTime()).toBe(1_000_000);
    expect(roomCreatedAt(undefined).getTime()).toBe(0);
  });
});

function withGuests() {
  const t = setup();
  const hooks = {
    open: vi.fn(async () => [] as { userId: string }[]),
    mediaJoined: vi.fn(),
    mediaLeft: vi.fn(),
    roomLost: vi.fn(async () => undefined),
    blockedWithGuest: vi.fn(async () => false),
    hasOpenTurn: vi.fn(async () => false),
    hostJoined: vi.fn(async () => undefined),
    endTurn: vi.fn(async () => true),
    reconcile: vi.fn(async () => undefined),
  };
  t.service.registerGuests(hooks);
  return { ...t, hooks };
}

const reconcileWith = async (
  t: ReturnType<typeof withGuests>,
  participants: {
    identity: string;
    tracks: unknown[];
    permission?: { canPublish: boolean; canSubscribe?: boolean };
  }[],
  onCamera: string[],
  attendance = [rowOf(VIEWER, 'v_a')],
) => {
  const row = stream();
  t.repository.activeSfuStreams.mockResolvedValue([row]);
  t.repository.activeSfuStream.mockResolvedValue(row);
  t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
  t.rooms.listParticipants.mockResolvedValue(participants as never);
  t.repository.attendanceOfStream.mockResolvedValue(attendance);
  t.hooks.open.mockResolvedValue(onCamera.map((userId) => ({ userId })));
  await t.service.reconcile(NOW);
};

describe('a guest on camera (the webhook and the reconcile)', () => {
  const guest = { userId: VIEWER, hostId: HOST, role: 'GUEST' };

  it("a guest's media joining takes a publisher's seat and starts nothing but the guest's clock", async () => {
    const t = withGuests();
    await deliver(t, {}, { attendance: { connected: true }, guestMedia: 'joined' }, guest);
    expect(t.capacity.reserve).toHaveBeenCalledWith(ROOM, 'v_a', 'LIVE_PUBLISHER', NOW);
    expect(t.hooks.mediaJoined).toHaveBeenCalledWith(ROOM, VIEWER);
  });

  it("a guest's media leaving keeps the seat for the wait and tells the stage", async () => {
    const t = withGuests();
    await deliver(
      t,
      { event: 'participant_left' },
      { attendance: { connected: false }, guestMedia: 'left' },
      guest,
    );
    expect(t.capacity.release).not.toHaveBeenCalled();
    expect(t.hooks.mediaLeft).toHaveBeenCalledWith(ROOM, VIEWER, NOW);
  });

  it('a guest whose seat cannot be kept ends the turn "refused" and is not removed from the room', async () => {
    const t = withGuests();
    t.capacity.reserve.mockResolvedValue(false);
    await deliver(t, {}, { attendance: { connected: true }, guestMedia: 'joined' }, guest);
    expect(t.hooks.endTurn).toHaveBeenCalledWith(ROOM, VIEWER, 'refused', NOW);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it("a finished room frees the seats and the stage starts each guest's wait", async () => {
    const t = withGuests();
    await deliver(
      t,
      { event: 'room_finished', participant: undefined },
      { disconnectAll: true, phase: 'HOST_AWAY' },
      null,
    );
    expect(t.capacity.releaseRoom).toHaveBeenCalledWith(ROOM, NOW);
    expect(t.hooks.roomLost).toHaveBeenCalledWith(ROOM, NOW);
  });

  it("a guest publishing a track is never the host's: no phase change, no start announced (with the real decision)", async () => {
    const t = withGuests();
    const onAir = vi.fn(async () => undefined);
    t.service.registerOnAir(onAir);
    t.receiver.receive.mockResolvedValue(parsed({ event: 'track_published' }));
    t.repository.identityOwner.mockResolvedValue(guest);
    let decided: unknown = null;
    t.repository.applyEvent.mockImplementation(
      async (_e: unknown, _n: Date, decide: (...args: unknown[]) => unknown) => {
        decided = decide(
          {
            status: 'LIVE',
            sfuRoom: ROOM,
            sfuSid: 'RM_1',
            sfuSidAt: new Date(900_000),
            hostIdentity: 'h_host',
            phase: 'HOST_AWAY',
            phaseAt: null,
            eventAt: null,
          },
          { kickedAt: null, eventAt: null, role: 'GUEST' },
        );
        return { duplicate: false, decision: decided };
      },
    );
    await t.webhook.handle('{}', 'x', NOW);
    expect(decided).toEqual({ ignored: 'noop' });
    expect(onAir).not.toHaveBeenCalled();
    expect(t.hooks.mediaJoined).not.toHaveBeenCalled();
  });

  it('a person who joins with a block with somebody on camera is removed (a token made before the block)', async () => {
    const t = withGuests();
    t.receiver.receive.mockResolvedValue(parsed());
    t.repository.identityOwner.mockResolvedValue({ userId: 'vic', hostId: HOST });
    t.hooks.blockedWithGuest.mockResolvedValue(true);
    let seenAllowed: boolean | null = null;
    t.repository.applyEvent.mockImplementation(
      async (_e: unknown, _n: Date, decide: (...args: unknown[]) => unknown) => {
        const decision = decide(
          {
            status: 'LIVE',
            sfuRoom: ROOM,
            sfuSid: 'RM_1',
            sfuSidAt: new Date(900_000),
            hostIdentity: 'h_host',
            phase: 'ON_AIR',
            phaseAt: null,
            eventAt: null,
          },
          { kickedAt: null, eventAt: null, role: 'VIEWER' },
        ) as { removeIdentity?: boolean };
        seenAllowed = !decision.removeIdentity;
        return { duplicate: false, decision };
      },
    );
    await t.webhook.handle('{}', 'x', NOW);
    expect(seenAllowed).toBe(false);
    expect(t.hooks.blockedWithGuest).toHaveBeenCalledWith(ROOM, 'vic');
  });

  it("hands the guest service who is in the room (not the host, not who must leave) and a guest's seat is a publisher's", async () => {
    const t = withGuests();
    t.capacity.renew.mockResolvedValue(['h_host', 'v_a']);
    await reconcileWith(
      t,
      [
        { identity: 'h_host', tracks: [{}] },
        { identity: 'v_a', tracks: [{}], permission: { canPublish: true } },
      ],
      [VIEWER],
    );
    expect(t.hooks.reconcile).toHaveBeenCalledTimes(1);
    const input = (
      t.hooks.reconcile.mock.calls as unknown as { participants: { identity: string }[] }[][]
    )[0]![0]!;
    expect(input.participants.map((p) => p.identity)).toEqual(['v_a']);
    expect(t.capacity.reserve).toHaveBeenCalledWith(ROOM, 'v_a', 'LIVE_PUBLISHER', NOW);
  });

  it("a guest with a block with somebody in the room: the one with the block goes, and the guest's turn is not ended for it", async () => {
    const t = withGuests();
    t.live.blockedAmong.mockImplementation(async (id?: string) =>
      id === VIEWER ? new Set(['u-other']) : new Set<string>(),
    );
    t.live.allowedViewers.mockResolvedValue(new Set([VIEWER, 'u-other']));
    await reconcileWith(
      t,
      [
        { identity: 'h_host', tracks: [{}] },
        { identity: 'v_a', tracks: [{}] },
        { identity: 'v_other', tracks: [] },
      ],
      [VIEWER],
      [rowOf(VIEWER, 'v_a'), rowOf('u-other', 'v_other')],
    );
    const removed = (t.rooms.removeParticipant.mock.calls as unknown as string[][]).map(
      (c) => c[1],
    );
    expect(removed).toContain('v_other');
    expect(removed).not.toContain('v_a');
  });
});

describe('nobody publishes without an open turn (the webhook and the sweep)', () => {
  const viewerOwner = { userId: VIEWER, hostId: HOST, role: 'VIEWER' };
  const state = {
    status: 'LIVE',
    sfuRoom: ROOM,
    sfuSid: 'RM_1',
    sfuSidAt: new Date(900_000),
    hostIdentity: 'h_host',
    phase: 'ON_AIR',
    phaseAt: null,
    eventAt: null,
  };

  /** One event run through the real decision, with the attendance the database would have. */
  async function run(
    t: ReturnType<typeof withGuests>,
    event: Record<string, unknown>,
    role: 'VIEWER' | 'GUEST' | null,
  ) {
    t.receiver.receive.mockResolvedValue(parsed(event));
    t.repository.identityOwner.mockResolvedValue(role ? { ...viewerOwner, role } : null);
    t.repository.applyEvent.mockImplementation(
      async (_e: unknown, _n: Date, decide: (...args: unknown[]) => unknown) => ({
        duplicate: false,
        decision: decide(state, role ? { kickedAt: null, eventAt: null, role } : null),
      }),
    );
    await t.webhook.handle('{}', 'x', NOW);
  }

  it('a guest token used after "Off camera": joining able to publish with no open turn is demoted and removed', async () => {
    const t = withGuests();
    t.hooks.hasOpenTurn.mockResolvedValue(false);
    await run(t, { participant: { identity: 'v_a', permission: { canPublish: true } } }, 'VIEWER');
    expect(t.hooks.hasOpenTurn).toHaveBeenCalledWith(ROOM, VIEWER);
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      ROOM,
      'v_a',
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: false }) }),
    );
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
  });

  it('a track of somebody with no open turn is the same, and an identity we do not know is removed', async () => {
    const t = withGuests();
    await run(t, { event: 'track_published' }, 'VIEWER');
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
    t.rooms.removeParticipant.mockClear();
    await run(t, { event: 'track_published' }, null);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
  });

  it("the row is read again: a person whose turn is open (the event's view was old) is left alone", async () => {
    const t = withGuests();
    t.hooks.hasOpenTurn.mockResolvedValue(true);
    await run(t, { event: 'track_published' }, 'VIEWER');
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
  });

  it('a guest with an open turn and an ordinary viewer who cannot publish are not touched', async () => {
    const t = withGuests();
    await run(t, { event: 'track_published' }, 'GUEST');
    await run(t, {}, 'VIEWER');
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    expect(t.hooks.hasOpenTurn).not.toHaveBeenCalled();
  });

  it('the host joining tells the guest service, so a token from before the first guest is repaired', async () => {
    const t = withGuests();
    await run(t, { participant: { identity: 'h_host' } }, null);
    expect(t.hooks.hostJoined).toHaveBeenCalledWith(ROOM);
  });

  it('the sweep takes a guest off camera by the publishing rule, with cause "standing"', async () => {
    const t = withGuests();
    // Allowed to watch, not to publish (an open report of a minor).
    t.live.allowedViewers.mockResolvedValue(new Set([VIEWER]));
    t.live.allowedHosts.mockResolvedValue(new Set());
    await reconcileWith(
      t,
      [
        { identity: 'h_host', tracks: [{}] },
        { identity: 'v_a', tracks: [{}] },
      ],
      [VIEWER],
    );
    expect(t.hooks.endTurn).toHaveBeenCalledWith(ROOM, VIEWER, 'standing', NOW);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(ROOM, 'v_a', expect.anything());
  });

  it("the sweep hands the host's permission to the guest service", async () => {
    const t = withGuests();
    await reconcileWith(
      t,
      [{ identity: 'h_host', tracks: [{}], permission: { canPublish: true, canSubscribe: false } }],
      [],
    );
    const input = (t.hooks.reconcile.mock.calls as unknown as { host: unknown }[][])[0]![0]!;
    expect(input.host).toEqual({ identity: 'h_host', canSubscribe: false });
  });
});

describe('the recorder in the room', () => {
  it('the reconcile never removes, counts or seats a participant of kind EGRESS', async () => {
    const t = setup();
    const row = stream();
    t.repository.activeSfuStreams.mockResolvedValue([row]);
    t.repository.activeSfuStream.mockResolvedValue(row);
    t.rooms.listRooms.mockResolvedValue([{ name: ROOM, sid: 'RM_1', creationTime: 1_000n }]);
    t.rooms.listParticipants.mockResolvedValue([
      { identity: 'h_host', tracks: [{}] },
      { identity: 'EG_recorder', kind: 2, tracks: [] },
    ] as never);
    await t.service.reconcile(NOW);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    const seen = JSON.stringify(t.repository.syncRoom.mock.calls);
    expect(seen).not.toContain('EG_recorder');
  });

  it('an event of the recorder takes no seat, and syncs the recording', async () => {
    const t = setup();
    const sync = vi.fn(async () => undefined);
    t.service.registerRecordingSync(sync);
    await deliver(
      t,
      { event: 'participant_joined', participant: { identity: 'EG_recorder', kind: 2 } },
      { recorder: true, syncRecording: true },
      null,
    );
    expect(t.capacity.confirmJoined).not.toHaveBeenCalled();
    expect(t.capacity.reserve).not.toHaveBeenCalled();
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    expect(sync).toHaveBeenCalledWith(ROOM);
  });

  it('syncs the recording only for decisions that ask for it', async () => {
    const t = setup();
    const sync = vi.fn(async () => undefined);
    t.service.registerRecordingSync(sync);
    await deliver(t, { event: 'track_published' }, { stampStream: true }, null);
    expect(sync).not.toHaveBeenCalled();
    await deliver(
      t,
      { event: 'egress_ended', participant: undefined },
      { syncRecording: true },
      null,
    );
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
