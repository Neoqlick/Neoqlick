import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import type { AdultSafetyService } from '../adult/adult-safety.service.js';
import type { SwipeFlashRepository } from './swipe-flash.repository.js';
import { LIVE_HOST_FIRST_CONNECT_MS, LIVE_HOST_GRACE_MS } from './swipe-live.rules.js';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveService, type LiveRoomHooks } from './swipe-live.service.js';
import type { SwipeNoticesService } from './swipe-notices.service.js';
import type { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

import type { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import type { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';

/** The SFU is not involved in the mesh rules these specs cover. */
const fakeSfu = () =>
  ({
    registerEnder: vi.fn(),
    isSfu: vi.fn(async () => false),
    attended: vi.fn(async () => true),
    wasKicked: vi.fn(async () => false),
    closeRoom: vi.fn(async () => undefined),
    reconcile: vi.fn(async () => undefined),
    silentFor: vi.fn(() => 0),
    onBlock: vi.fn(async () => undefined),
    removeUser: vi.fn(async () => undefined),
  }) as unknown as SwipeLiveSfuService;

const HOST = 'host';
const ID = 'stream-1';

function setup() {
  const repository = {
    endLive: vi.fn(async () => ({
      id: ID,
      hostId: HOST,
      title: 't',
      practice: false,
      counted: true,
    })),
    addCounts: vi.fn(async () => undefined),
    summaryOf: vi.fn(),
    deleteExpiredPractices: vi.fn(async () => [] as string[]),
    isPractice: vi.fn(async () => false),
    activeStreams: vi.fn(async () => [] as { id: string; hostId: string; startedAt: Date }[]),
    expiredMeshIds: vi.fn(async () => [] as string[]),
    allowedHosts: vi.fn(async (ids: string[]) => new Set(ids)),
    allowedViewers: vi.fn(async (ids: string[]) => new Set(ids)),
    activeIdsOfHost: vi.fn(async () => [ID]),
    findAnyById: vi.fn(),
    isBlockedBetween: vi.fn(async () => false),
    reportLiveStream: vi.fn(),
    isHostOf: vi.fn(async () => true),
  };
  const events = new AdultEvents();
  const sfu = fakeSfu();
  const config = { isTest: true, liveRelayViewerBudget: 80 } as unknown as AppConfigService;
  const service = new SwipeLiveService(
    repository as unknown as SwipeLiveRepository,
    {} as SwipeFlashRepository,
    config,
    { record: vi.fn(async () => undefined) } as unknown as SwipeSocialMetricsService,
    { recordNotice: vi.fn(async () => undefined) } as unknown as SwipeNoticesService,
    { record: vi.fn(async () => undefined) } as unknown as ActivityService,
    {} as AdultSafetyService,
    events,
    sfu,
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
  const hooks = {
    forceEnd: vi.fn(() => null),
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
  service.registerRoomHooks(hooks as LiveRoomHooks);
  return { service, repository, hooks, events, sfu };
}

describe('SwipeLiveService.endStream', () => {
  it('closes the room even when the row was already ended or missing', async () => {
    const t = setup();
    t.repository.endLive.mockResolvedValue(null as never);
    await expect(t.service.endStream(ID, 'host-ended')).resolves.toBeNull();
    expect(t.hooks.forceEnd).toHaveBeenCalledWith(ID, 'host-ended');
    expect(t.service.wasClosed(ID)).toBe(true);
  });

  it('closes the room when the write fails and throws only to callers that await it', async () => {
    const t = setup();
    t.repository.endLive.mockRejectedValue(new Error('database down'));
    await expect(t.service.endStream(ID, 'host-ended')).rejects.toThrow('database down');
    expect(t.hooks.forceEnd).toHaveBeenCalledTimes(1);
  });

  it('never rejects through endStreamSafely or endFromGateway, and still closes the room', async () => {
    const t = setup();
    t.repository.endLive.mockRejectedValue(new Error('database down'));
    await expect(t.service.endStreamSafely(ID, 'moderation')).resolves.toBeNull();
    await expect(t.service.endFromGateway(ID, HOST)).resolves.toBeUndefined();
    expect(t.hooks.forceEnd).toHaveBeenCalledTimes(2);
  });

  it('only writes the row when it is not written already (a report ends it in its own transaction)', async () => {
    const t = setup();
    await t.service.endStream(ID, 'moderation', { written: true });
    expect(t.repository.endLive).not.toHaveBeenCalled();
    expect(t.hooks.forceEnd).toHaveBeenCalledWith(ID, 'moderation');
  });

  it('keeps what a closed room held when it is closed again', async () => {
    const t = setup();
    t.hooks.forceEnd.mockReturnValueOnce({
      attendees: new Set(['a']),
      kicked: new Set(),
      transcript: [{ from: 'a', text: 'hi', at: 'now' }],
    } as never);
    await t.service.endStream(ID, 'host-ended');
    await t.service.endStream(ID, 'host-ended');
    t.repository.findAnyById.mockResolvedValue({
      id: ID,
      hostId: HOST,
      status: 'ENDED',
      startedAt: new Date(),
      endedAt: new Date(),
      audience: 'DECK',
      reviewedAt: null,
    });
    t.repository.reportLiveStream.mockResolvedValue(null);
    await t.service.reportStream('a', { liveId: ID, reason: 'OTHER', details: null });
    expect(t.repository.reportLiveStream.mock.calls[0]![0]).toMatchObject({
      transcript: [{ from: 'a', text: 'hi', at: 'now' }],
      mayEnd: false,
    });
  });
});

describe('SwipeLiveService.sweep', () => {
  it('with the SFU silent for minutes, a Live whose host is not on the chat ends; others go on', async () => {
    const t = setup();
    const startedAt = new Date();
    t.repository.activeStreams.mockResolvedValue(
      ['here', 'gone'].map((id) => ({ id, hostId: HOST, startedAt, sfuRoom: id })),
    );
    t.hooks.rooms.mockReturnValue([
      {
        streamId: 'here',
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    const later = new Date(Date.now() + 10 * 60_000);
    await t.service.sweep(later);
    expect(t.repository.endLive).not.toHaveBeenCalled();
    vi.mocked(t.sfu.silentFor).mockReturnValue(4 * 60_000);
    await t.service.sweep(later);
    expect(t.repository.endLive).not.toHaveBeenCalled();
    vi.mocked(t.sfu.silentFor).mockReturnValue(5 * 60_000);
    await t.service.sweep(later);
    expect(t.repository.endLive).toHaveBeenCalledTimes(1);
    expect(t.hooks.forceEnd).toHaveBeenCalledWith('gone', 'host-left');
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes a room that has no Live on air behind it', async () => {
    const t = setup();
    t.hooks.rooms.mockReturnValue([
      {
        streamId: 'zombie',
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    await t.service.sweep();
    expect(t.hooks.forceEnd).toHaveBeenCalledWith('zombie', 'ended');
  });

  it('ends a Live whose host has not connected since the boot, after the grace window', async () => {
    const t = setup();
    const old = new Date(Date.now() - 3_600_000);
    t.repository.activeStreams.mockResolvedValue([{ id: ID, hostId: HOST, startedAt: old }]);
    await t.service.sweep(new Date(Date.now() + 1_000));
    expect(t.repository.endLive).not.toHaveBeenCalled();
    await t.service.sweep(new Date(Date.now() + LIVE_HOST_GRACE_MS + 1_000));
    expect(t.repository.endLive).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ hostId: HOST }),
    );
    expect(t.hooks.forceEnd).toHaveBeenCalledWith(ID, 'host-ended');
  });

  it('gives a host who just started time to connect', async () => {
    const t = setup();
    const fresh = new Date();
    t.repository.activeStreams.mockResolvedValue([{ id: ID, hostId: HOST, startedAt: fresh }]);
    await t.service.sweep(new Date(fresh.getTime() + LIVE_HOST_GRACE_MS + 1_000));
    expect(t.repository.endLive).not.toHaveBeenCalled();
    await t.service.sweep(new Date(fresh.getTime() + LIVE_HOST_FIRST_CONNECT_MS + 1_000));
    expect(t.repository.endLive).toHaveBeenCalledTimes(1);
  });

  it('leaves a Live alone while its host is connected', async () => {
    const t = setup();
    t.repository.activeStreams.mockResolvedValue([
      { id: ID, hostId: HOST, startedAt: new Date(Date.now() - 3_600_000) },
    ]);
    t.hooks.rooms.mockReturnValue([
      {
        streamId: ID,
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    await t.service.sweep(new Date(Date.now() + 10 * 60_000));
    expect(t.repository.endLive).not.toHaveBeenCalled();
  });

  it('ends the Live of a host out of standing and drops the viewers out of standing', async () => {
    const t = setup();
    t.repository.activeStreams.mockResolvedValue([{ id: ID, hostId: HOST, startedAt: new Date() }]);
    t.repository.allowedHosts.mockResolvedValue(new Set());
    t.hooks.rooms.mockReturnValue([
      {
        streamId: ID,
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: ['v1', 'v2'],
      },
    ]);
    t.repository.allowedViewers.mockResolvedValue(new Set(['v2']));
    await t.service.sweep();
    expect(t.repository.endLive).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ status: 'ENDED_BY_TEAM' }),
    );
    expect(t.hooks.dropViewers).toHaveBeenCalledWith(new Set(['v1']), 'standing');
  });
});

describe('SwipeLiveService closed rooms', () => {
  it('forgets who attended a closed room after 30 minutes, with or without comments', async () => {
    const t = setup();
    t.hooks.forceEnd.mockReturnValueOnce({
      attendees: new Set(['a']),
      kicked: new Set(['k']),
      transcript: [],
    } as never);
    await t.service.endStream(ID, 'host-ended');
    t.repository.findAnyById.mockResolvedValue({
      id: ID,
      hostId: HOST,
      status: 'ENDED',
      startedAt: new Date(Date.now() + 1_000),
      endedAt: new Date(),
      audience: 'DECK',
      reviewedAt: null,
    });
    t.repository.reportLiveStream.mockResolvedValue(null);
    await t.service.sweep(new Date(Date.now() + 5 * 60_000));
    await t.service.reportStream('a', { liveId: ID, reason: 'OTHER', details: null });
    expect(t.repository.reportLiveStream).toHaveBeenCalledTimes(1);

    await t.service.sweep(new Date(Date.now() + 31 * 60_000));
    await t.service.reportStream('a', { liveId: ID, reason: 'OTHER', details: null });
    expect(t.repository.reportLiveStream).toHaveBeenCalledTimes(1);
  });
});

describe('SwipeLiveService standing events', () => {
  it('ends what the person hosts and drops their viewer sockets', async () => {
    const t = setup();
    t.service.onApplicationBootstrap();
    t.hooks.rooms.mockReturnValue([
      {
        streamId: 'room',
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    t.events.standing.next({ userId: HOST, scope: 'SWIPE', cause: 'SUSPENDED' });
    await vi.waitFor(() => expect(t.hooks.dropViewers).toHaveBeenCalled());
    expect(t.hooks.forceEnd).toHaveBeenCalledWith('room', 'suspended');
    expect(t.repository.endLive).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ status: 'ENDED_BY_TEAM', endReason: 'Account suspended' }),
    );
    expect(t.hooks.dropViewers).toHaveBeenCalledWith(new Set([HOST]), 'standing');
    t.service.onModuleDestroy();
  });

  it('leaves a Live alone when the person is suspended in Cruising only', async () => {
    const t = setup();
    t.service.onApplicationBootstrap();
    t.hooks.rooms.mockReturnValue([
      {
        streamId: 'room',
        hostUserId: HOST,
        hostConnected: true,
        hostLastDisconnectAt: null,
        viewerUserIds: [],
      },
    ]);
    t.events.standing.next({ userId: HOST, scope: 'CRUISING', cause: 'SUSPENDED' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.hooks.forceEnd).not.toHaveBeenCalled();
    expect(t.hooks.dropViewers).not.toHaveBeenCalled();
    t.service.onModuleDestroy();
  });
});

const stream = (overrides: Record<string, unknown> = {}) => ({
  id: ID,
  hostId: HOST,
  status: 'LIVE',
  audience: 'DECK',
  startedAt: new Date(Date.now() + 1_000),
  endedAt: null,
  reviewedAt: null,
  ...overrides,
});

describe('SwipeLiveService.reportStream attendance', () => {
  it('answers null (404) for someone who never joined a Live that started after the boot', async () => {
    const t = setup();
    t.repository.findAnyById.mockResolvedValue(stream());
    expect(
      await t.service.reportStream('x', { liveId: ID, reason: 'MINOR', details: null }),
    ).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it('lets an attendee end it at once unless kicked or blocked', async () => {
    const t = setup();
    t.repository.findAnyById.mockResolvedValue(stream());
    t.repository.reportLiveStream.mockResolvedValue(null);
    t.hooks.attendedBy.mockReturnValue(true);
    await t.service.reportStream('x', { liveId: ID, reason: 'MINOR', details: null });
    expect(t.repository.reportLiveStream.mock.calls.at(-1)![0]).toMatchObject({ mayEnd: true });

    t.hooks.isKicked.mockReturnValue(true);
    await t.service.reportStream('x', { liveId: ID, reason: 'MINOR', details: null });
    expect(t.repository.reportLiveStream.mock.calls.at(-1)![0]).toMatchObject({ mayEnd: false });

    t.hooks.isKicked.mockReturnValue(false);
    t.repository.isBlockedBetween.mockResolvedValue(true);
    await t.service.reportStream('x', { liveId: ID, reason: 'MINOR', details: null });
    expect(t.repository.reportLiveStream.mock.calls.at(-1)![0]).toMatchObject({ mayEnd: false });
  });

  it('never ends at once for another reason', async () => {
    const t = setup();
    t.repository.findAnyById.mockResolvedValue(stream());
    t.repository.reportLiveStream.mockResolvedValue(null);
    t.hooks.attendedBy.mockReturnValue(true);
    await t.service.reportStream('x', { liveId: ID, reason: 'OTHER', details: null });
    expect(t.repository.reportLiveStream.mock.calls.at(-1)![0]).toMatchObject({ mayEnd: false });
  });
});

describe('SwipeLiveService.reportStream: a moderator reports a comment', () => {
  const COMMENT = 'comment-1';
  const AUTHOR = 'author';
  const MOD = 'mod';
  const result = {
    report: { id: 'r1' },
    hostId: HOST,
    hostNickname: 'h',
    reportedId: AUTHOR,
    reportedNickname: 'Ana',
    ended: false,
    onAir: true,
  };
  const report = (
    t: ReturnType<typeof setup>,
    input: { reason?: 'MINOR' | 'OTHER'; reporter?: string } = {},
  ) =>
    t.service.reportStream(input.reporter ?? MOD, {
      liveId: ID,
      reason: input.reason ?? 'OTHER',
      details: null,
      commentId: COMMENT,
    });
  const ready = () => {
    const t = setup();
    t.repository.findAnyById.mockResolvedValue(stream({ sfuRoom: 'room-1' }));
    t.repository.reportLiveStream.mockResolvedValue(result);
    t.hooks.isModerator.mockReturnValue(true);
    t.hooks.commentAuthorOf.mockReturnValue(AUTHOR);
    return t;
  };

  it('C1 a moderator of the room, a comment of the room: a report about its author, for review only', async () => {
    const t = ready();
    const done = await report(t, { reason: 'MINOR' });
    expect(done).toMatchObject({
      reportId: 'r1',
      reportedId: AUTHOR,
      nickname: 'Ana',
      live: 'on-air',
    });
    expect(t.repository.reportLiveStream.mock.calls[0]![0]).toMatchObject({
      reporterId: MOD,
      streamId: ID,
      reason: 'MINOR',
      mayEnd: false,
      comment: { id: COMMENT, authorId: AUTHOR },
    });
  });

  it('C2 a plain report of the Live is unchanged: no comment, and it may end the Live', async () => {
    const t = ready();
    t.hooks.attendedBy.mockReturnValue(true);
    t.repository.findAnyById.mockResolvedValue(stream());
    await t.service.reportStream(MOD, { liveId: ID, reason: 'MINOR', details: null });
    const call = t.repository.reportLiveStream.mock.calls[0]![0] as Record<string, unknown>;
    expect(call).not.toHaveProperty('comment');
    expect(call).toMatchObject({ mayEnd: true });
  });

  it('C3 somebody who is not a moderator now gets the 404, and it never becomes a report of the Live', async () => {
    const t = ready();
    t.hooks.isModerator.mockReturnValue(false);
    expect(await report(t)).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it("C4 a comment that is not there, or the reporter's own, is the same 404", async () => {
    const t = ready();
    t.hooks.commentAuthorOf.mockReturnValue(null);
    expect(await report(t)).toBeNull();
    t.hooks.commentAuthorOf.mockReturnValue(MOD);
    expect(await report(t)).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it('C5 an author with a block with the moderator is the same 404', async () => {
    const t = ready();
    t.repository.isBlockedBetween.mockResolvedValue(true);
    expect(await report(t)).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it('C6 a moderator who was removed, or never attended, or a Live of the mesh: the same 404', async () => {
    const t = ready();
    (t.sfu.wasKicked as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
    expect(await report(t)).toBeNull();
    (t.sfu.attended as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    expect(await report(t)).toBeNull();
    t.repository.findAnyById.mockResolvedValue(stream());
    t.hooks.attendedBy.mockReturnValue(true);
    expect(await report(t)).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it('C7 the host cannot report a comment, and nobody can after 30 minutes from the end', async () => {
    const t = ready();
    expect(await report(t, { reporter: HOST })).toBeNull();
    t.repository.findAnyById.mockResolvedValue(
      stream({ sfuRoom: 'room-1', status: 'ENDED', endedAt: new Date(Date.now() - 31 * 60_000) }),
    );
    expect(await report(t)).toBeNull();
    expect(t.repository.reportLiveStream).not.toHaveBeenCalled();
  });

  it('C8 after the end, the closed room answers for 30 minutes: its moderators and its authors, never a question', async () => {
    const t = ready();
    t.repository.findAnyById.mockResolvedValue(
      stream({ sfuRoom: 'room-1', status: 'ENDED', endedAt: new Date(Date.now() - 60_000) }),
    );
    t.hooks.forceEnd.mockReturnValueOnce({
      attendees: new Set([MOD]),
      kicked: new Set<string>(),
      transcript: [
        { id: COMMENT, from: 'Ana', text: 'hi', at: 'x' },
        { id: 'question-1', from: 'Ana', text: 'q', at: 'x', question: true },
      ],
      authors: new Map([
        [COMMENT, AUTHOR],
        ['question-1', AUTHOR],
      ]),
      moderators: new Set([MOD]),
    } as never);
    await t.service.endStream(ID, 'host-ended');
    t.hooks.isModerator.mockReturnValue(null);
    t.hooks.commentAuthorOf.mockReturnValue(null);
    expect(await report(t)).toMatchObject({ reportedId: AUTHOR });
    expect(t.repository.reportLiveStream.mock.calls.at(-1)![0]).toMatchObject({
      comment: { id: COMMENT, authorId: AUTHOR },
    });
    expect(
      await t.service.reportStream(MOD, {
        liveId: ID,
        reason: 'OTHER',
        details: null,
        commentId: 'question-1',
      }),
    ).toBeNull();
    expect(await report(t, { reporter: 'someone-else' })).toBeNull();
  });
});

const VIEWER = 'viewer';

function budgetSetup(budget: number) {
  const t = setup();
  const sfu = fakeSfu();
  const flash = {
    authorState: vi.fn(async () => ({
      exists: true,
      active: true,
      sharedSuspension: false,
      verified: false,
      profile: {
        termsVersion: SWIPE_TERMS_VERSION,
        suspendedAt: null,
        suspendedUntil: null,
        nickname: 'v',
      },
    })),
  };
  const repository = {
    ...t.repository,
    findActiveById: vi.fn(async () => ({ id: ID, hostId: HOST, audience: 'DECK' })),
    hostAllowed: vi.fn(async () => true),
    isBlockedBetween: vi.fn(async () => false),
    isMatchBetween: vi.fn(async () => false),
  };
  const service = new SwipeLiveService(
    repository as unknown as SwipeLiveRepository,
    flash as unknown as SwipeFlashRepository,
    {
      isTest: true,
      isProduction: false,
      liveRelayViewerBudget: budget,
      turn: { urls: [], secret: undefined, userKey: 'k' },
    } as unknown as AppConfigService,
    { record: vi.fn(async () => undefined) } as unknown as SwipeSocialMetricsService,
    { recordNotice: vi.fn(async () => undefined) } as unknown as SwipeNoticesService,
    { record: vi.fn(async () => undefined) } as unknown as ActivityService,
    {} as AdultSafetyService,
    new AdultEvents(),
    sfu,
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
  service.registerRoomHooks(t.hooks as LiveRoomHooks);
  return { service, hooks: t.hooks, sfu };
}

describe('SwipeLiveService.issueTicket and the relay budget', () => {
  const user = { id: VIEWER } as never;

  it('does not count the caller twice when they are already watching another Live', async () => {
    const t = budgetSetup(2);
    // Two sockets on the server: the caller's (in another Live) and somebody else's.
    t.hooks.viewerCount.mockReturnValue(2);
    t.hooks.rooms.mockReturnValue([
      { streamId: 'other-live', viewerUserIds: [VIEWER] },
      { streamId: ID, viewerUserIds: ['someone'] },
    ] as never);
    await expect(t.service.issueTicket(user, ID)).resolves.toMatchObject({ role: 'viewer' });
  });

  it('refuses a newcomer when the others already fill the budget', async () => {
    const t = budgetSetup(2);
    t.hooks.viewerCount.mockReturnValue(2);
    t.hooks.rooms.mockReturnValue([
      { streamId: 'other-live', viewerUserIds: ['a'] },
      { streamId: ID, viewerUserIds: ['b'] },
    ] as never);
    await expect(t.service.issueTicket(user, ID)).rejects.toMatchObject({
      response: { code: 'LIVE_CAPACITY' },
    });
  });

  it('marks the ticket of an SFU viewer only at their first admission, so the room announces one join', async () => {
    const t = budgetSetup(80);
    const access = { token: 'jwt', url: 'wss://rtc', expiresIn: 120 };
    (t.sfu as unknown as { isSfu: ReturnType<typeof vi.fn> }).isSfu.mockResolvedValue(true);
    const admission = vi.fn();
    Object.assign(t.sfu, { viewerAdmission: admission, wasKicked: vi.fn(async () => false) });
    admission.mockResolvedValueOnce({ access, firstJoin: true });
    admission.mockResolvedValueOnce({ access, firstJoin: false });

    const first = await t.service.issueTicket(user, ID);
    expect(t.service.redeemTicket(first.ticket)).toMatchObject({ sfu: true, firstJoin: true });
    const second = await t.service.issueTicket(user, ID);
    expect(t.service.redeemTicket(second.ticket)).not.toHaveProperty('firstJoin');
  });
});

function kicking() {
  const t = setup();
  const order: string[] = [];
  const sfu = t.sfu as unknown as { kick: ReturnType<typeof vi.fn> };
  sfu.kick = vi.fn(async () => {
    order.push('kick');
  });
  const guests = (t.service as unknown as { guests: { onKick: ReturnType<typeof vi.fn> } }).guests;
  guests.onKick = vi.fn(async () => {
    order.push('turn');
  });
  return { t, sfu, guests, order };
}

describe('SwipeLiveService.kickFromSfu: the kick first, the turn after, each on its own', () => {
  it('removes the person first and then ends their turn', async () => {
    const k = kicking();
    await k.t.service.kickFromSfu(ID, 'v1');
    expect(k.order).toEqual(['kick', 'turn']);
  });

  it('a stage that fails does not undo the kick', async () => {
    const k = kicking();
    k.guests.onKick.mockRejectedValue(new Error('database down'));
    await expect(k.t.service.kickFromSfu(ID, 'v1')).resolves.toBeUndefined();
    expect(k.sfu.kick).toHaveBeenCalledWith(ID, 'v1');
  });

  it('a kick that fails still ends the turn, and the failure is not hidden', async () => {
    const k = kicking();
    k.sfu.kick.mockRejectedValue(new Error('livekit down'));
    await expect(k.t.service.kickFromSfu(ID, 'v1')).rejects.toThrow('livekit down');
    expect(k.guests.onKick).toHaveBeenCalledWith(ID, 'v1');
  });
});

describe('SwipeLiveService: the summary of an ended Live', () => {
  const counts = { hearts: 7, comments: 3 };
  const endedRow = {
    id: ID,
    hostId: HOST,
    title: 't',
    practice: false,
    counted: true,
  };

  it('takes the room counters once, before the room closes, and writes them with the end', async () => {
    const t = setup();
    const order: string[] = [];
    t.hooks.takeCounts.mockImplementation(() => {
      order.push('take');
      return counts;
    });
    t.hooks.forceEnd.mockImplementation(() => {
      order.push('close');
      return null;
    });
    await t.service.endStream(ID, 'host-ended', { hostId: HOST });
    expect(order).toEqual(['take', 'close']);
    expect(t.hooks.takeCounts).toHaveBeenCalledTimes(1);
    expect(t.repository.endLive).toHaveBeenCalledWith(ID, expect.objectContaining({ counts }));
    // Written with the end: nobody writes them again.
    expect(t.hooks.returnCounts).not.toHaveBeenCalled();
    expect(t.repository.addCounts).not.toHaveBeenCalled();
  });

  it('gives the counters back when the end did not write them: an end that lost the race, a failed write, a failed tally', async () => {
    for (const result of [
      () => Promise.resolve(null),
      () => Promise.reject(new Error('database down')),
      () => Promise.resolve({ ...endedRow, counted: false }),
    ]) {
      const t = setup();
      t.hooks.takeCounts.mockReturnValue(counts);
      t.repository.endLive.mockImplementation(result as never);
      await t.service.endStreamSafely(ID, 'host-ended', { hostId: HOST });
      expect(t.hooks.returnCounts).toHaveBeenCalledWith(ID, counts);
    }
  });

  it('writes them to the row as an increment when the room is gone, and never fails the end for it', async () => {
    const t = setup();
    t.hooks.takeCounts.mockReturnValue(counts);
    t.hooks.returnCounts.mockReturnValue(false);
    t.repository.endLive.mockResolvedValue(null as never);
    await expect(t.service.endStream(ID, 'host-ended')).resolves.toBeNull();
    expect(t.repository.addCounts).toHaveBeenCalledWith(ID, counts);

    const failing = setup();
    failing.hooks.takeCounts.mockReturnValue(counts);
    failing.hooks.returnCounts.mockReturnValue(false);
    failing.repository.endLive.mockResolvedValue(null as never);
    failing.repository.addCounts.mockRejectedValue(new Error('database down'));
    await expect(failing.service.endStream(ID, 'host-ended')).resolves.toBeNull();
  });

  it('keeps the counters of a Live whose row a report ended already, and writes nothing twice', async () => {
    const t = setup();
    t.hooks.takeCounts.mockReturnValue(counts);
    await t.service.endStream(ID, 'moderation', { written: true });
    expect(t.repository.endLive).not.toHaveBeenCalled();
    expect(t.hooks.returnCounts).toHaveBeenCalledWith(ID, counts);
  });

  it('writes what a room still held when it closed, and nothing for an empty room', async () => {
    const held = setup();
    held.hooks.forceEnd.mockReturnValue({
      counts,
      attendees: new Set(),
      kicked: new Set(),
      transcript: [],
      authors: new Map(),
      moderators: new Set(),
    } as never);
    await held.service.endStream(ID, 'host-ended', { hostId: HOST });
    expect(held.repository.addCounts).toHaveBeenCalledWith(ID, counts);

    const empty = setup();
    await empty.service.endStream(ID, 'host-ended', { hostId: HOST });
    expect(empty.repository.addCounts).not.toHaveBeenCalled();
  });

  it('a practice that is deleted keeps no counters', async () => {
    const practice = setup();
    practice.hooks.takeCounts.mockReturnValue(counts);
    practice.repository.endLive.mockResolvedValue({ ...endedRow, practice: true } as never);
    await practice.service.endStream(ID, 'host-ended', { hostId: HOST });
    expect(practice.hooks.returnCounts).not.toHaveBeenCalled();
    expect(practice.repository.addCounts).not.toHaveBeenCalled();
  });

  it('the SFU clock end takes the counters too, and gives them back when it keeps the Live', async () => {
    const t = setup();
    t.service.onApplicationBootstrap();
    const ender = (t.sfu.registerEnder as ReturnType<typeof vi.fn>).mock.calls[0]![0] as (
      id: string,
      reason: string,
      guard: unknown,
    ) => Promise<unknown>;
    t.hooks.takeCounts.mockReturnValue(counts);
    await ender(ID, 'host-left', { phase: 'STARTING', before: new Date(0) });
    expect(t.repository.endLive).toHaveBeenCalledWith(ID, expect.objectContaining({ counts }));
    expect(t.hooks.returnCounts).not.toHaveBeenCalled();

    // A host who published meanwhile keeps the Live: the write finds nothing and the room keeps them.
    t.repository.endLive.mockResolvedValue(null as never);
    await ender(ID, 'host-left', { phase: 'STARTING', before: new Date(0) });
    expect(t.hooks.returnCounts).toHaveBeenCalledWith(ID, counts);
  });

  it('answers the host with the numbers and the length in whole seconds', async () => {
    const t = setup();
    t.repository.summaryOf.mockResolvedValue({
      startedAt: new Date('2026-12-25T10:00:00.000Z'),
      endedAt: new Date('2026-12-25T10:12:34.999Z'),
      watchers: 9,
      peakViewers: 5,
      hearts: 40,
      comments: 11,
      newMatches: 2,
    } as never);
    await expect(t.service.summary(HOST, ID)).resolves.toEqual({
      duration: 754,
      watchers: 9,
      peakViewers: 5,
      hearts: 40,
      comments: 11,
      newMatches: 2,
    });
    expect(t.repository.summaryOf).toHaveBeenCalledWith(ID, HOST);
  });

  it('is a 404 for anyone else, for a Live that has not ended and for a Live that is gone', async () => {
    const t = setup();
    t.repository.summaryOf.mockResolvedValue(null as never);
    await expect(t.service.summary('someone', ID)).rejects.toMatchObject({ status: 404 });
    t.repository.summaryOf.mockResolvedValue({ endedAt: null } as never);
    await expect(t.service.summary(HOST, ID)).rejects.toMatchObject({ status: 404 });
  });

  it('never says fewer people than were there at once (a Live from before the count)', async () => {
    const t = setup();
    t.repository.summaryOf.mockResolvedValue({
      startedAt: new Date(0),
      endedAt: new Date(60_000),
      watchers: 0,
      peakViewers: 5,
      hearts: 0,
      comments: 0,
      newMatches: 0,
    } as never);
    await expect(t.service.summary(HOST, ID)).resolves.toMatchObject({
      watchers: 5,
      peakViewers: 5,
    });
  });

  it('asks for no standing: a suspended host reads it', async () => {
    const t = setup();
    t.repository.summaryOf.mockResolvedValue({
      startedAt: new Date(0),
      endedAt: new Date(1500),
      watchers: 0,
      peakViewers: 0,
      hearts: 0,
      comments: 0,
      newMatches: 0,
    } as never);
    await expect(t.service.summary(HOST, ID)).resolves.toMatchObject({ duration: 1 });
  });
});
