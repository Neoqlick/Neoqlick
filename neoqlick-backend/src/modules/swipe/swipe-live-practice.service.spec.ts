import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import type { AdultSafetyService } from '../adult/adult-safety.service.js';
import type { SwipeFlashRepository } from './swipe-flash.repository.js';
import { LIVE_PRACTICE_MAX_MS } from './swipe-live.rules.js';
import type { EndedLive, SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveService, type LiveRoomHooks } from './swipe-live.service.js';
import type { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import type { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import type { SwipeNoticesService } from './swipe-notices.service.js';
import type { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

/**
 * The practice Live in the service: how it starts, what a start that replaces it does to its room,
 * `go`, every way of ending it (each deletes its room, the row being gone), and the counters.
 */

const NOW = new Date('2026-12-25T12:00:00Z');
const HOST = 'host-1';
const ID = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const user = { id: HOST } as never;

const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  hostId: HOST,
  title: '',
  audience: 'DECK',
  viewerCount: 0,
  peakViewers: 0,
  startedAt: NOW,
  reviewedAt: null,
  sfuRoom: ID,
  status: 'PRACTICE',
  host: { swipeProfile: { nickname: 'Ana' }, adultVerification: null, swipePhotos: [] },
  ...over,
});

const stateOk = () => ({
  exists: true,
  active: true,
  sharedSuspension: false,
  verified: false,
  livePublicPhoto: true,
  openMinorReport: false,
  profile: {
    termsVersion: SWIPE_TERMS_VERSION,
    suspendedAt: null,
    suspendedUntil: null,
    nickname: 'Ana',
  },
});

function setup() {
  const order: string[] = [];
  const repository = {
    createStream: vi.fn(async (_input: unknown, _now: Date) => ({
      stream: { id: ID },
      replaced: null as string | null,
    })),
    findActiveById: vi.fn(async (..._args: unknown[]) => row() as unknown),
    findProfile: vi.fn(async () => stateOk().profile),
    endLive: vi.fn(async (..._args: unknown[]) => ended(true) as EndedLive | null),
    deleteExpiredPractices: vi.fn(async (_cutoff: Date) => [] as string[]),
    expiredMeshIds: vi.fn(async () => [] as string[]),
    activeStreams: vi.fn(
      async () => [] as { id: string; hostId: string; startedAt: Date; sfuRoom: string | null }[],
    ),
    activeIdsOfHost: vi.fn(async () => [ID]),
    allowedHosts: vi.fn(async (ids: string[]) => new Set(ids)),
    allowedViewers: vi.fn(async (ids: string[]) => new Set(ids)),
    isHostOf: vi.fn(async () => true),
    isPractice: vi.fn(async () => true),
    goLive: vi.fn(async (..._args: unknown[]) => ({
      stream: { id: ID, sfuRoom: ID, sfuPhase: 'ON_AIR' },
      already: false,
    })) as unknown as ReturnType<typeof vi.fn>,
    listActiveForViewer: vi.fn(async () => ({ streams: [], matchHostIds: new Set<string>() })),
    isBlockedBetween: vi.fn(async () => false),
    isMatchBetween: vi.fn(async () => false),
    hostAllowed: vi.fn(async () => true),
  };
  const flash = { authorState: vi.fn(async () => stateOk() as unknown) };
  const enderOf: { run: (id: string, reason: string, guard: unknown) => Promise<unknown> } = {
    run: async () => null,
  };
  const sfu = {
    assertAvailable: vi.fn(),
    registerEnder: vi.fn((fn: typeof enderOf.run) => {
      enderOf.run = fn;
    }),
    reserveHost: vi.fn(async () => {
      order.push('reserve');
    }),
    ensureRoom: vi.fn(async () => {
      order.push('ensure');
    }),
    closeRoom: vi.fn(async (id: string, known?: { sfu: true }) => {
      order.push(`close:${id}:${known ? 'told' : 'asked'}:start`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`close:${id}:end`);
    }),
    announceOnAir: vi.fn(),
    isSfu: vi.fn(async () => true),
    attended: vi.fn(async () => true),
    wasKicked: vi.fn(async () => false),
    reconcile: vi.fn(async () => undefined),
    silentFor: vi.fn(() => 0),
    onBlock: vi.fn(async () => undefined),
    removeUser: vi.fn(async () => undefined),
  };
  const metrics = { record: vi.fn(async (..._args: unknown[]) => undefined) };
  const hooks = {
    forceEnd: vi.fn((..._args: unknown[]) => null),
    takeCounts: vi.fn(() => ({ hearts: 0, comments: 0 })),
    returnCounts: vi.fn(() => true),
    handleBlock: vi.fn(),
    transcriptOf: vi.fn(() => []),
    isKicked: vi.fn(() => false),
    isModerator: vi.fn((): boolean | null => null),
    commentAuthorOf: vi.fn((): string | null => null),
    attendedBy: vi.fn(() => false),
    viewerCount: vi.fn(() => 0),
    rooms: vi.fn(() => [] as ReturnType<LiveRoomHooks['rooms']>),
    dropViewers: vi.fn(),
    hostLive: vi.fn(),
    recordingChanged: vi.fn(),
  };
  const events = new AdultEvents();
  const service = new SwipeLiveService(
    repository as unknown as SwipeLiveRepository,
    flash as unknown as SwipeFlashRepository,
    { isTest: true, isProduction: false, liveRelayViewerBudget: 80 } as unknown as AppConfigService,
    metrics as unknown as SwipeSocialMetricsService,
    { recordNotice: vi.fn(async () => undefined) } as unknown as SwipeNoticesService,
    { record: vi.fn(async () => undefined) } as unknown as ActivityService,
    {} as AdultSafetyService,
    events,
    sfu as unknown as SwipeLiveSfuService,
    {
      onBlock: vi.fn(async () => undefined),
      onStanding: vi.fn(async () => undefined),
      onKick: vi.fn(async () => undefined),
      forget: vi.fn(),
      blockedWithGuest: vi.fn(async () => false),
      beforeTicket: vi.fn(async () => null),
    } as unknown as SwipeLiveGuestService,
    {
      onChange: vi.fn(),
      plan: vi.fn(async () => false),
      canRecord: vi.fn(async () => false),
      flags: vi.fn(async () => null),
      syncRecording: vi.fn(),
    } as unknown as SwipeLiveRecordingService,
  );
  service.registerRoomHooks(hooks as LiveRoomHooks);
  service.onApplicationBootstrap();
  return {
    service,
    repository,
    flash,
    sfu,
    metrics,
    hooks,
    events,
    order,
    runEnder: (reason: string) =>
      enderOf.run(ID, reason, { phase: 'STARTING', before: new Date(NOW.getTime() - 60_000) }),
  };
}

const ended = (practice: boolean): EndedLive => ({
  id: ID,
  hostId: HOST,
  title: '',
  practice,
  counted: true,
});

type T = ReturnType<typeof setup>;
const recorded = (t: T) => t.metrics.record.mock.calls.map((call) => call[0]);
const practiceInput = { title: '', audience: 'DECK' as const, sfu: true, practice: true };

describe('starting a practice', () => {
  it('makes a practice row on the SFU and answers its card with practice: true; nothing is counted', async () => {
    const t = setup();
    const card = await t.service.start(user, practiceInput, NOW);
    expect(t.repository.createStream).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: HOST, sfu: true, practice: true }),
      NOW,
    );
    expect(card).toMatchObject({ id: ID, practice: true, mine: true, sfu: true });
    expect(recorded(t)).toEqual([]);
    // The host asks for it: it is the one reader that may see a practice.
    expect(t.repository.findActiveById).toHaveBeenCalledWith(ID, HOST);
  });

  it('a real start counts live.started and its card has no practice key', async () => {
    const t = setup();
    t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
    const card = await t.service.start(user, { ...practiceInput, practice: false }, NOW);
    expect(card).not.toHaveProperty('practice');
    expect(recorded(t)).toEqual(['live.started']);
  });

  it('the practice it replaces is closed, its room asked of nobody, and its seats free before the new seat', async () => {
    const t = setup();
    t.repository.createStream.mockResolvedValue({ stream: { id: ID }, replaced: OLD });
    await t.service.start(user, practiceInput, NOW);
    expect(t.order).toEqual([`close:${OLD}:told:start`, `close:${OLD}:end`, 'reserve', 'ensure']);
    expect(t.hooks.forceEnd).toHaveBeenCalledWith(OLD, 'replaced');
    expect(t.sfu.closeRoom).toHaveBeenCalledWith(OLD, { sfu: true });
  });

  it('a real start replaces the practice too (a practice never causes a capacity of its own)', async () => {
    const t = setup();
    t.repository.createStream.mockResolvedValue({ stream: { id: ID }, replaced: OLD });
    t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
    await t.service.start(user, { ...practiceInput, practice: false }, NOW);
    expect(t.order.slice(0, 3)).toEqual([`close:${OLD}:told:start`, `close:${OLD}:end`, 'reserve']);
  });

  it('a refused start (a Live on air, the held case) closes nothing and leaves the practice alone', async () => {
    const t = setup();
    t.repository.createStream.mockResolvedValueOnce({ active: true } as never);
    await expect(t.service.start(user, practiceInput, NOW)).rejects.toMatchObject({
      response: { code: 'LIVE_ACTIVE' },
    });
    t.repository.createStream.mockResolvedValueOnce({ held: true } as never);
    await expect(t.service.start(user, practiceInput, NOW)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(t.sfu.closeRoom).not.toHaveBeenCalled();
    expect(t.hooks.forceEnd).not.toHaveBeenCalled();
  });

  it('a room that cannot be made ends the new practice and closes its room without asking the row', async () => {
    const t = setup();
    t.sfu.ensureRoom.mockRejectedValue(new Error('livekit down'));
    await expect(t.service.start(user, practiceInput, NOW)).rejects.toThrow('livekit down');
    expect(t.repository.endLive).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ hostId: HOST, endReason: 'sfu-error' }),
    );
    expect(t.sfu.closeRoom).toHaveBeenCalledWith(ID, { sfu: true });
    expect(recorded(t)).toEqual([]);
  });

  it('a practice that another start replaced meanwhile closes the room it has just made', async () => {
    const t = setup();
    t.repository.findActiveById.mockResolvedValue(null);
    await expect(t.service.start(user, practiceInput, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.sfu.closeRoom).toHaveBeenCalledExactlyOnceWith(ID, { sfu: true });
    expect(t.order.indexOf('ensure')).toBeLessThan(t.order.indexOf(`close:${ID}:told:start`));
  });

  it('a reload meets no LIVE_ACTIVE: two practices in a row are two starts that succeed', async () => {
    const t = setup();
    await t.service.start(user, practiceInput, NOW);
    t.repository.createStream.mockResolvedValue({ stream: { id: ID }, replaced: ID });
    await expect(t.service.start(user, practiceInput, NOW)).resolves.toMatchObject({
      practice: true,
    });
  });
});

describe('go: the practice becomes the Live', () => {
  it('counts live.started, claims the announcement when on air, and tells the host socket', async () => {
    const t = setup();
    t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
    const card = await t.service.goLive(user, ID, NOW);
    expect(card).not.toHaveProperty('practice');
    expect(recorded(t)).toEqual(['live.started']);
    expect(t.sfu.announceOnAir).toHaveBeenCalledWith(ID, NOW);
    expect(t.hooks.hostLive).toHaveBeenCalledWith(ID);
    expect(t.hooks.forceEnd).not.toHaveBeenCalled();
    expect(t.sfu.closeRoom).not.toHaveBeenCalled();
  });

  it('in STARTING or HOST_AWAY it announces nothing now: the webhook or the reconcile does', async () => {
    for (const sfuPhase of ['STARTING', 'HOST_AWAY']) {
      const t = setup();
      t.repository.goLive.mockResolvedValue({
        stream: { id: ID, sfuRoom: ID, sfuPhase },
        already: false,
      });
      t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
      await t.service.goLive(user, ID, NOW);
      expect(t.sfu.announceOnAir).not.toHaveBeenCalled();
      expect(t.hooks.hostLive).toHaveBeenCalledWith(ID);
    }
  });

  it('twice: the second is the same answer and counts, announces and tells nothing again', async () => {
    const t = setup();
    t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
    t.repository.goLive.mockResolvedValue({ stream: { id: ID, sfuRoom: ID }, already: true });
    const card = await t.service.goLive(user, ID, NOW);
    expect(card).toMatchObject({ id: ID, mine: true });
    expect(recorded(t)).toEqual([]);
    expect(t.sfu.announceOnAir).not.toHaveBeenCalled();
    expect(t.hooks.hostLive).not.toHaveBeenCalled();
  });

  it('anybody else, or a row that is not there, is a 404 and nothing is read or written', async () => {
    const t = setup();
    t.repository.isHostOf.mockResolvedValue(false);
    await expect(t.service.goLive({ id: 'other' } as never, ID, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.repository.goLive).not.toHaveBeenCalled();
    t.repository.isHostOf.mockResolvedValue(true);
    t.repository.goLive.mockResolvedValue(null);
    await expect(t.service.goLive(user, ID, NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.hooks.hostLive).not.toHaveBeenCalled();
  });

  it("a standing that changed since the practice is the start's own refusal, and the practice stays", async () => {
    const t = setup();
    t.flash.authorState.mockResolvedValue({ ...stateOk(), sharedSuspension: true });
    await expect(t.service.goLive(user, ID, NOW)).rejects.toMatchObject({
      response: { code: 'ACCOUNT_SUSPENDED' },
    });
    t.flash.authorState.mockResolvedValue({ ...stateOk(), openMinorReport: true });
    await expect(t.service.goLive(user, ID, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.repository.goLive).not.toHaveBeenCalled();
    expect(t.repository.endLive).not.toHaveBeenCalled();
    expect(t.sfu.closeRoom).not.toHaveBeenCalled();
  });

  it('the held case after a non-consensual end is a generic 403', async () => {
    const t = setup();
    t.repository.goLive.mockResolvedValue({ held: true });
    await expect(t.service.goLive(user, ID, NOW)).rejects.toMatchObject({
      message: 'Publishing is not available',
    });
    expect(recorded(t)).toEqual([]);
    expect(t.hooks.hostLive).not.toHaveBeenCalled();
  });

  it('racing the end or the cap: the write that lost has no row, a 404, and no Live was announced', async () => {
    const t = setup();
    t.repository.goLive.mockResolvedValue(null);
    await expect(t.service.goLive(user, ID, NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(recorded(t)).toEqual([]);
    expect(t.sfu.announceOnAir).not.toHaveBeenCalled();
  });
});

/** What a deleted practice leaves behind: its room closed without asking the row, and no end counted. */
const toldOf = (t: T, id = ID) => ({
  closed: t.sfu.closeRoom.mock.calls.some((call) => call[0] === id && call[1]?.sfu === true),
  forced: t.hooks.forceEnd.mock.calls.some((call) => call[0] === id),
  counted: recorded(t).includes('live.ended'),
});
const TOLD = { closed: true, forced: true, counted: false };

describe('every way of deleting a practice deletes its room (the row is gone: the caller says so)', () => {
  it("the host's end by REST", async () => {
    const t = setup();
    await t.service.endByHost(HOST, ID, NOW);
    expect(toldOf(t)).toEqual(TOLD);
  });

  it("the host's end by socket, and the grace that ends it when the host left", async () => {
    const t = setup();
    await t.service.endFromGateway(ID, HOST);
    expect(toldOf(t)).toEqual(TOLD);
    expect(t.repository.endLive).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ hostId: HOST }),
    );
  });

  it('a lost standing (suspension, deactivation, deletion), also for a host with no socket', async () => {
    const t = setup();
    t.events.standing.next({ userId: HOST, scope: 'SWIPE', cause: 'SUSPENDED' });
    await vi.waitFor(() => expect(t.sfu.closeRoom).toHaveBeenCalledWith(ID, { sfu: true }));
    expect(recorded(t)).not.toContain('live.ended');
  });

  it('the SFU asks for the end: a host who never connected, and one who left', async () => {
    for (const reason of ['host-never-connected', 'host-left']) {
      const t = setup();
      await t.runEnder(reason);
      expect(toldOf(t)).toEqual(TOLD);
    }
  });

  it('the sweep: a host who left (the SFU silent) and a host out of standing', async () => {
    // The service counts the silence from when this process started: that is the test's clock, not the machine's.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW.getTime() - 3_600_000));
    const t = setup();
    vi.useRealTimers();
    t.repository.activeStreams.mockResolvedValue([
      { id: ID, hostId: HOST, startedAt: new Date(NOW.getTime() - 3_600_000), sfuRoom: ID },
    ]);
    t.sfu.silentFor.mockReturnValue(Number.MAX_SAFE_INTEGER);
    await t.service.sweep(NOW);
    expect(toldOf(t)).toEqual(TOLD);

    const out = setup();
    out.repository.activeStreams.mockResolvedValue([
      { id: ID, hostId: HOST, startedAt: NOW, sfuRoom: ID },
    ]);
    out.repository.allowedHosts.mockResolvedValue(new Set());
    await out.service.sweep(NOW);
    expect(toldOf(out)).toEqual(TOLD);
  });

  it('the sweep closes the room of a practice whose row is gone (a zombie)', async () => {
    const t = setup();
    t.hooks.rooms.mockReturnValue([
      {
        streamId: ID,
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    await t.service.sweep(NOW);
    expect(t.hooks.forceEnd).toHaveBeenCalledWith(ID, 'ended');
    expect(t.sfu.closeRoom).toHaveBeenCalledWith(ID, undefined);
  });

  it('the cap: 30 minutes, one write, and only what it deleted is closed', async () => {
    const t = setup();
    t.repository.deleteExpiredPractices.mockResolvedValue([ID, OLD]);
    await t.service.sweep(NOW);
    expect(t.repository.deleteExpiredPractices).toHaveBeenCalledWith(
      new Date(NOW.getTime() - LIVE_PRACTICE_MAX_MS),
    );
    expect(LIVE_PRACTICE_MAX_MS).toBe(30 * 60 * 1000);
    expect(toldOf(t, ID)).toEqual(TOLD);
    expect(toldOf(t, OLD)).toEqual(TOLD);
    // Nothing deleted, nothing closed: a practice that just went live is left alone.
    const idle = setup();
    await idle.service.sweep(NOW);
    expect(idle.sfu.closeRoom).not.toHaveBeenCalled();
  });

  it('a start that replaces it (told above), and a room that could not be made (told above)', async () => {
    const t = setup();
    t.repository.createStream.mockResolvedValue({ stream: { id: ID }, replaced: OLD });
    await t.service.start(user, practiceInput, NOW);
    expect(t.sfu.closeRoom).toHaveBeenCalledWith(OLD, { sfu: true });
  });

  it('an end of a Live on air is not told: its row says it was on the SFU', async () => {
    const t = setup();
    t.repository.endLive.mockResolvedValue(ended(false));
    await t.service.endByHost(HOST, ID, NOW);
    expect(t.sfu.closeRoom).toHaveBeenCalledWith(ID, undefined);
    expect(recorded(t)).toEqual(['live.ended']);
  });

  it('the team cannot end a practice: for them it is not there, and nothing closes', async () => {
    const t = setup();
    await expect(
      t.service.adminEnd({ id: 'admin' } as never, ID, undefined, NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(t.repository.endLive).not.toHaveBeenCalled();
    expect(t.sfu.closeRoom).not.toHaveBeenCalled();
  });
});

describe('the counters: a practice is never counted', () => {
  it('live.ended is not written for a deleted practice, by any end', async () => {
    const t = setup();
    await t.service.endStreamSafely(ID, 'host-ended', { hostId: HOST });
    await t.runEnder('host-left');
    await t.service.endByHost(HOST, ID, NOW);
    expect(recorded(t)).toEqual([]);
  });

  it('live.started is written once, at go, and not at the start of a practice', async () => {
    const t = setup();
    await t.service.start(user, practiceInput, NOW);
    expect(recorded(t)).toEqual([]);
    t.repository.findActiveById.mockResolvedValue(row({ status: 'LIVE' }));
    await t.service.goLive(user, ID, NOW);
    expect(recorded(t)).toEqual(['live.started']);
  });
});

describe('who reads a practice', () => {
  it('the card and the ticket ask as the person who reads: only the host is let in', async () => {
    const t = setup();
    t.repository.findActiveById.mockResolvedValue(null);
    await expect(t.service.getOne({ id: 'stranger' } as never, ID, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.repository.findActiveById).toHaveBeenCalledWith(ID, 'stranger');
  });

  it("a viewer's ticket never reaches a practice; the host's does", async () => {
    const t = setup();
    t.repository.findActiveById.mockImplementation(async (_id: unknown, asker: unknown) =>
      asker === HOST ? row() : null,
    );
    const payload = (role: 'host' | 'viewer', userId: string) => ({
      streamId: ID,
      hostId: HOST,
      userId,
      role,
      nickname: 'n',
      verified: false,
      expiresAt: NOW.getTime() + 30_000,
    });
    expect(await t.service.admit(payload('host', HOST), NOW)).toBe('ok');
    expect(await t.service.admit(payload('viewer', 'somebody'), NOW)).toBe('ended');
  });

  it('the list says that this API has practices, and is otherwise as it was', async () => {
    const t = setup();
    expect(await t.service.list(user, NOW)).toEqual({
      items: [],
      can: { practice: true, schedule: true, record: false },
    });
  });
});
