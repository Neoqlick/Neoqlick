import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import type { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import type { SfuTokenService } from '../../common/sfu/sfu-token.service.js';
import type { OpenGuest, SwipeLiveGuestRepository } from './swipe-live-guest.repository.js';
import { LIVE_GUEST_GONE_MS, type GuestCause } from './swipe-live-guest.rules.js';
import { SwipeLiveGuestService, type GuestEvent } from './swipe-live-guest.service.js';
import type { SwipeLiveRepository } from './swipe-live.repository.js';
import type { SwipeLiveSfuService } from './swipe-live-sfu.service.js';

const STREAM = 'stream-1';
const HOST = 'host';
const NOW = new Date('2026-12-24T10:00:00Z');
const idOf = (userId: string) => `v_${userId}`;

const guest = (userId: string, slot = 1): OpenGuest => ({
  id: `row-${userId}`,
  userId,
  slot,
  startedAt: NOW,
  nickname: userId,
  verified: false,
});

function setup(open: OpenGuest[] = []) {
  const state = { open, closeOnce: new Set<string>() };
  const events: GuestEvent[] = [];
  const repository = {
    open: vi.fn(async () => state.open),
    openOf: vi.fn(
      async (_s: string, userId: string) => state.open.find((g) => g.userId === userId) ?? null,
    ),
    isOpen: vi.fn(async (turnId: string) => state.open.some((g) => g.id === turnId)),
    isKicked: vi.fn(async () => false),
    hostOf: vi.fn(async () => ({ hostId: HOST, nickname: 'Host', identity: 'h_host' })),
    connectedUserIds: vi.fn(async () => [] as string[]),
    streamsWhereOnCamera: vi.fn(
      async () => [] as { streamId: string; hostId: string; guestIds: string[] }[],
    ),
    promote: vi.fn(),
    // Like the transaction: the first caller closes the row, the others find it closed.
    closeTurn: vi.fn(
      async (
        input: { userId: string; onlyIfAbsent?: boolean; turnId?: string },
        seat: (db: unknown) => Promise<void>,
      ) => {
        const row = state.open.find(
          (g) => g.userId === input.userId && (!input.turnId || g.id === input.turnId),
        );
        if (!row) return { closed: false };
        state.open = state.open.filter((g) => g !== row);
        await seat({});
        return { closed: true, slot: row.slot, nickname: row.nickname, hostId: HOST };
      },
    ),
  };
  const live = { blockedAmong: vi.fn(async () => new Set<string>()) };
  const rooms = {
    updateParticipant: vi.fn(async (_room: string, _identity: string, _change?: unknown) => true),
    removeParticipant: vi.fn(async () => undefined),
    listParticipants: vi.fn(async () => [] as { identity: string; tracks: unknown[] }[]),
  };
  const tokens = { identity: vi.fn((_k: string, _s: string, userId: string) => idOf(userId)) };
  const capacity = {
    changeKind: vi.fn(
      async (_r: string, _i: string, _k: string, _o?: unknown) =>
        'change' as 'change' | 'full' | 'same' | 'missing',
    ),
    release: vi.fn(async () => undefined),
  };
  const sfu = {
    registerGuests: vi.fn(),
    assertAvailable: vi.fn(),
    hostIdentityOf: vi.fn(() => 'h_host'),
    expelFromStream: vi.fn(async () => undefined),
  };
  const service = new SwipeLiveGuestService(
    repository as unknown as SwipeLiveGuestRepository,
    live as unknown as SwipeLiveRepository,
    rooms as unknown as SfuRoomsService,
    tokens as unknown as SfuTokenService,
    capacity as unknown as SfuCapacityService,
    sfu as unknown as SwipeLiveSfuService,
  );
  service.onEvent((event) => events.push(event));
  return { service, repository, live, rooms, capacity, sfu, events, state };
}

const promoted = {
  ok: true as const,
  turnId: 'row-ana',
  slot: 1,
  nickname: 'ana',
  hostId: HOST,
  hostIdentity: 'h_host',
  hostNickname: 'Host',
  onCamera: 1,
};
const goInput = { streamId: STREAM, userId: 'ana', offer: 'live' as const, roomUserIds: ['ana'] };

describe('SwipeLiveGuestService.go', () => {
  it('G9: promotes, gives the guest the camera, tells the host, and says it to the room', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    expect(await t.service.go(goInput, NOW)).toEqual({ ok: true, slot: 1 });
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      expect.objectContaining({ name: 'ana', metadata: '1' }),
    );
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      'h_host',
      expect.objectContaining({ permission: expect.objectContaining({ canSubscribe: true }) }),
    );
    expect(t.events.map((e) => e.kind)).toEqual(['went-on', 'changed']);
  });

  it('passes the judge of the transaction a publishing check and takes the seat as a publisher, creating it if there is none', async () => {
    const t = setup();
    t.repository.promote.mockImplementation(async (_input, _judge, seat) => {
      await seat({});
      return promoted;
    });
    t.state.open = [guest('ana')];
    await t.service.go(goInput, NOW);
    expect(t.capacity.changeKind).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      'LIVE_PUBLISHER',
      expect.objectContaining({ createIfMissing: true }),
    );
  });

  it('refuses without an SFU, and passes on what the transaction decided (expired, refused, full) without touching the SFU', async () => {
    for (const answer of [
      { refused: 'expired' },
      { refused: 'refused' },
      { full: true },
    ] as const) {
      const t = setup();
      t.repository.promote.mockResolvedValue(answer);
      expect(await t.service.go(goInput, NOW)).toEqual(answer);
      expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
      expect(t.events).toEqual([]);
    }
    const t = setup();
    t.sfu.assertAvailable.mockImplementation(() => {
      throw new Error('off');
    });
    expect(await t.service.go(goInput, NOW)).toEqual({ refused: 'refused' });
    expect(t.repository.promote).not.toHaveBeenCalled();
  });

  it('a seat the budget has no room for is the transaction\'s "full": the seat callback says so', async () => {
    const t = setup();
    t.capacity.changeKind.mockResolvedValue('full');
    let seatAnswer: boolean | null = null;
    t.repository.promote.mockImplementation(async (_i, _j, seat) => {
      seatAnswer = await seat({});
      return { full: true };
    });
    expect(await t.service.go(goInput, NOW)).toEqual({ full: true });
    expect(seatAnswer).toBe(false);
  });

  it('a block made while the transaction ran: the turn is closed "refused", the seat goes back, nothing is told', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    t.live.blockedAmong.mockResolvedValue(new Set(['bob']));
    expect(await t.service.go({ ...goInput, roomUserIds: ['ana', 'bob'] }, NOW)).toEqual({
      refused: 'refused',
    });
    expect(t.state.open).toEqual([]);
    expect(t.capacity.changeKind).toHaveBeenLastCalledWith(
      STREAM,
      idOf('ana'),
      'LIVE_VIEWER',
      expect.objectContaining({ createIfMissing: false }),
    );
    expect(t.events.map((e) => e.kind)).not.toContain('went-on');
  });

  it('the SFU failing after the commit: the row is closed "refused" and the seat is back to a viewer\'s', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    t.rooms.updateParticipant.mockResolvedValue(false);
    expect(await t.service.go(goInput, NOW)).toEqual({ refused: 'refused' });
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'ana', cause: 'refused' }),
      expect.any(Function),
    );
    expect(t.state.open).toEqual([]);
    expect(t.capacity.changeKind).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      'LIVE_VIEWER',
      expect.anything(),
    );
    expect(t.events.map((e) => e.kind)).not.toContain('went-on');
  });

  it("the host's permission failing is not the guest's fault: the turn stands", async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    t.rooms.updateParticipant.mockImplementation(async (_r, identity) => identity !== 'h_host');
    expect(await t.service.go(goInput, NOW)).toEqual({ ok: true, slot: 1 });
  });
});

describe('SwipeLiveGuestService.endTurn: one effect, whatever the cause', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const causes: GuestCause[] = ['left', 'off', 'refused', 'blocked', 'standing', 'removed', 'gone'];

  it.each(causes)(
    '%s called twice: one close, one seat change, one permission change',
    async (cause) => {
      const t = setup([guest('ana')]);
      const results = await Promise.all([
        t.service.endTurn(STREAM, 'ana', cause, NOW),
        t.service.endTurn(STREAM, 'ana', cause, NOW),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(t.capacity.changeKind.mock.calls.length + t.capacity.release.mock.calls.length).toBe(
        1,
      );
      const sfuCalls =
        t.rooms.updateParticipant.mock.calls.length + t.rooms.removeParticipant.mock.calls.length;
      expect(sfuCalls).toBe(cause === 'gone' ? 0 : 1);
      expect(t.events.filter((e) => e.kind === 'turn-ended')).toHaveLength(1);
    },
  );

  it("a person who stays goes back to a viewer's seat and permission; one who leaves has the seat released and is removed", async () => {
    const stays = setup([guest('ana')]);
    await stays.service.endTurn(STREAM, 'ana', 'left', NOW);
    expect(stays.capacity.changeKind).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      'LIVE_VIEWER',
      expect.anything(),
    );
    expect(stays.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: false }) }),
    );
    const leaves = setup([guest('ana')]);
    await leaves.service.endTurn(STREAM, 'ana', 'blocked', NOW);
    expect(leaves.capacity.release).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      NOW,
      expect.anything(),
    );
    expect(leaves.rooms.removeParticipant).toHaveBeenCalled();
    expect(leaves.events.map((e) => e.kind)).toContain('remove');
  });

  it('a demoted person who still publishes five seconds later is removed, unless they are a guest again', async () => {
    const t = setup([guest('ana')]);
    t.rooms.listParticipants.mockResolvedValue([{ identity: idOf('ana'), tracks: [{}] }]);
    await t.service.endTurn(STREAM, 'ana', 'left', NOW);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(STREAM, idOf('ana'));

    const again = setup([guest('ana')]);
    again.rooms.listParticipants.mockResolvedValue([{ identity: idOf('ana'), tracks: [{}] }]);
    await again.service.endTurn(STREAM, 'ana', 'left', NOW);
    again.state.open = [guest('ana')];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(again.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('the host\'s "off camera" names the row: it ends that turn only, and nothing if the row is no longer open', async () => {
    const t = setup([guest('ana', 1), guest('bob', 2)]);
    expect(await t.service.endTurnById(STREAM, 'row-bob', 'off', NOW)).toBe(true);
    expect(t.state.open.map((g) => g.userId)).toEqual(['ana']);
    expect(await t.service.endTurnById(STREAM, 'row-bob', 'off', NOW)).toBe(false);
    // The place was taken by somebody else: the old row's id closes nothing of theirs.
    t.state.open = [{ ...guest('cleo', 2), id: 'row-new' }];
    expect(await t.service.endTurnById(STREAM, 'row-bob', 'off', NOW)).toBe(false);
    expect(t.state.open.map((g) => g.userId)).toEqual(['cleo']);
  });
});

const stream = (guestIds: string[]) => ({ streamId: STREAM, hostId: HOST, guestIds });

describe('SwipeLiveGuestService.onBlock', () => {
  it('host and guest, either way: the guest leaves', async () => {
    for (const [a, b] of [
      [HOST, 'ana'],
      ['ana', HOST],
    ] as const) {
      const t = setup([guest('ana')]);
      t.repository.streamsWhereOnCamera.mockResolvedValue([stream(['ana'])]);
      await t.service.onBlock(a, b);
      expect(t.state.open).toEqual([]);
      expect(t.repository.closeTurn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'ana', cause: 'blocked' }),
        expect.any(Function),
      );
    }
  });

  it('two guests: the one who was blocked leaves', async () => {
    const t = setup([guest('ana'), guest('bob', 2)]);
    t.repository.streamsWhereOnCamera.mockResolvedValue([stream(['ana', 'bob'])]);
    await t.service.onBlock('ana', 'bob');
    expect(t.state.open.map((g) => g.userId)).toEqual(['ana']);
  });

  it('a guest and a viewer, either way: the viewer leaves the room and the guest stays', async () => {
    for (const [a, b] of [
      ['ana', 'vic'],
      ['vic', 'ana'],
    ] as const) {
      const t = setup([guest('ana')]);
      t.repository.streamsWhereOnCamera.mockResolvedValue([stream(['ana'])]);
      await t.service.onBlock(a, b);
      expect(t.state.open.map((g) => g.userId)).toEqual(['ana']);
      expect(t.sfu.expelFromStream).toHaveBeenCalledWith(STREAM, 'vic');
      expect(t.events).toContainEqual({
        kind: 'remove',
        streamId: STREAM,
        userId: 'vic',
        reason: 'blocked',
      });
    }
  });

  it('nobody on camera in it: nothing changes', async () => {
    const t = setup([]);
    await t.service.onBlock('x', 'y');
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
    expect(t.sfu.expelFromStream).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveGuestService: the 30 seconds', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a guest whose media is gone loses the place after 30 seconds, cause "gone", only if still absent', async () => {
    const t = setup([guest('ana')]);
    t.service.mediaLeft(STREAM, 'ana', NOW);
    await vi.advanceTimersByTimeAsync(LIVE_GUEST_GONE_MS - 1);
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'ana', cause: 'gone', onlyIfAbsent: true }),
      expect.any(Function),
    );
  });

  it('back in time: the media is back (a new session joined) and the turn goes on', async () => {
    const t = setup([guest('ana')]);
    t.service.mediaLeft(STREAM, 'ana', NOW);
    await vi.advanceTimersByTimeAsync(10_000);
    t.service.mediaJoined(STREAM, 'ana');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
  });

  it('a second "left" does not restart the clock', async () => {
    const t = setup([guest('ana')]);
    t.service.mediaLeft(STREAM, 'ana', NOW);
    await vi.advanceTimersByTimeAsync(20_000);
    t.service.mediaLeft(STREAM, 'ana', NOW);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.repository.closeTurn).toHaveBeenCalledTimes(1);
  });

  it('the Live ending clears the clocks', async () => {
    const t = setup([guest('ana')]);
    t.service.mediaLeft(STREAM, 'ana', NOW);
    t.service.forget(STREAM);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
  });

  it('the room lost (the SFU finished it): every guest starts the wait', async () => {
    const t = setup([guest('ana'), guest('bob', 2)]);
    await t.service.roomLost(STREAM, NOW);
    await vi.advanceTimersByTimeAsync(LIVE_GUEST_GONE_MS);
    expect(t.repository.closeTurn).toHaveBeenCalledTimes(2);
  });

  it('after an API restart (no timers): the reconcile starts the wait for a guest who is not in the room, so no place is freed early or kept for ever', async () => {
    const t = setup([guest('ana')]);
    await t.service.reconcile({
      streamId: STREAM,
      hostIdentity: 'h_host',
      host: null,
      participants: [],
      identityOf: idOf,
      now: NOW,
    });
    await vi.advanceTimersByTimeAsync(LIVE_GUEST_GONE_MS - 1);
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.repository.closeTurn).toHaveBeenCalledTimes(1);
  });
});

const reconcile = (
  t: ReturnType<typeof setup>,
  participants: { identity: string; canPublish: boolean; tracks: number }[],
) =>
  t.service.reconcile({
    streamId: STREAM,
    hostIdentity: 'h_host',
    participants,
    identityOf: idOf,
    now: NOW,
  } as never);

describe('SwipeLiveGuestService.reconcile: both directions', () => {
  it('somebody who can publish and has no open turn is demoted, and removed if they still publish', async () => {
    const t = setup([]);
    await reconcile(t, [{ identity: idOf('eve'), canPublish: true, tracks: 2 }]);
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      idOf('eve'),
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: false }) }),
    );
    expect(t.rooms.removeParticipant).toHaveBeenCalled();
  });

  it("a guest who cannot publish is repaired, and their seat is a publisher's", async () => {
    const t = setup([guest('ana')]);
    await reconcile(t, [{ identity: idOf('ana'), canPublish: false, tracks: 0 }]);
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: true }) }),
    );
    expect(t.capacity.changeKind).toHaveBeenCalledWith(
      STREAM,
      idOf('ana'),
      'LIVE_PUBLISHER',
      expect.anything(),
    );
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it("a guest whose seat cannot be a publisher's goes back to watching", async () => {
    const t = setup([guest('ana')]);
    t.capacity.changeKind.mockImplementation(async (_r, _i, kind) =>
      kind === 'LIVE_PUBLISHER' ? 'full' : 'change',
    );
    await reconcile(t, [{ identity: idOf('ana'), canPublish: true, tracks: 1 }]);
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'ana', cause: 'refused' }),
      expect.any(Function),
    );
  });

  it('a turn that began after the list was read is not demoted by the sweep', async () => {
    const t = setup([]);
    // The list read first is empty; the turn is there when it is read again before the demotion.
    t.repository.open.mockResolvedValueOnce([]).mockResolvedValue([guest('ana')]);
    await reconcile(t, [{ identity: idOf('ana'), canPublish: true, tracks: 1 }]);
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('agreement changes nothing', async () => {
    const t = setup([guest('ana')]);
    await reconcile(t, [{ identity: idOf('ana'), canPublish: true, tracks: 1 }]);
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveGuestService: tickets, standing, kicks', () => {
  it('a guest who asks with stage keeps the turn; any other ticket ends it "gone"', async () => {
    const t = setup([guest('ana')]);
    expect(await t.service.beforeTicket(STREAM, 'ana', true)).toEqual({ name: 'ana', slot: 1 });
    expect(t.repository.closeTurn).not.toHaveBeenCalled();
    expect(await t.service.beforeTicket(STREAM, 'ana', false)).toBeNull();
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'gone' }),
      expect.any(Function),
    );
    expect(await t.service.beforeTicket(STREAM, 'bob', false)).toBeNull();
  });

  it('a lost standing ends the turns as "standing", a kick as "removed"', async () => {
    const t = setup([guest('ana')]);
    t.repository.streamsWhereOnCamera.mockResolvedValue([
      { streamId: STREAM, hostId: HOST, guestIds: ['ana'] },
    ]);
    await t.service.onStanding('ana');
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'standing' }),
      expect.any(Function),
    );
    const k = setup([guest('ana')]);
    await k.service.onKick(STREAM, 'ana');
    expect(k.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'removed' }),
      expect.any(Function),
    );
  });

  it('a person with a block with somebody on camera is found by blockedWithGuest, the guest themself is not', async () => {
    const t = setup([guest('ana')]);
    t.live.blockedAmong.mockResolvedValue(new Set(['ana']));
    expect(await t.service.blockedWithGuest(STREAM, 'vic')).toBe(true);
    expect(await t.service.blockedWithGuest(STREAM, 'ana')).toBe(false);
  });
});

describe('SwipeLiveGuestService: nobody on camera without an open turn', () => {
  const GRANT = expect.objectContaining({
    permission: expect.objectContaining({ canPublish: true }),
  });
  const REVOKE = expect.objectContaining({
    permission: expect.objectContaining({ canPublish: false }),
  });

  it('"back" while go() tells the SFU: the grant is taken back, the answer is refused and no line is said', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    // The turn is closed by the time the SFU has answered (the row is not open any more).
    t.state.open = [];
    expect(await t.service.go(goInput, NOW)).toEqual({ refused: 'refused' });
    const calls = t.rooms.updateParticipant.mock.calls.filter((c) => c[1] === idOf('ana'));
    expect(calls).toHaveLength(2);
    expect(calls[0]![2]).toEqual(GRANT);
    expect(calls[1]![2]).toEqual(REVOKE);
    expect(t.events.map((e) => e.kind)).not.toContain('went-on');
  });

  it('a failure after the row is committed closes the turn "refused" and answers the person', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    t.live.blockedAmong.mockRejectedValue(new Error('database down'));
    expect(await t.service.go(goInput, NOW)).toEqual({ refused: 'refused' });
    expect(t.state.open).toEqual([]);
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'refused' }),
      expect.any(Function),
    );
  });

  it('a kick that came while the transaction ran: the turn is closed "removed" and nothing is granted', async () => {
    const t = setup();
    t.repository.promote.mockResolvedValue(promoted);
    t.state.open = [guest('ana')];
    t.repository.isKicked.mockResolvedValue(true);
    expect(await t.service.go(goInput, NOW)).toEqual({ refused: 'refused' });
    expect(t.repository.closeTurn).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'removed' }),
      expect.any(Function),
    );
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
  });

  it('a ticket without stage ends the turn and takes the old session out of the SFU; with stage it keeps both', async () => {
    const t = setup([guest('ana')]);
    expect(await t.service.beforeTicket(STREAM, 'ana', true)).toEqual({ name: 'ana', slot: 1 });
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
    expect(await t.service.beforeTicket(STREAM, 'ana', false)).toBeNull();
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith(STREAM, idOf('ana'));
    // Nobody on camera: nothing to remove (the ticket may be anybody's).
    t.rooms.removeParticipant.mockClear();
    await t.service.beforeTicket(STREAM, 'ana', false);
    expect(t.rooms.removeParticipant).not.toHaveBeenCalled();
  });
});

describe('SwipeLiveGuestService: the list kept for the room', () => {
  it("a read that began before a change is not kept; the next read is the database's", async () => {
    const t = setup([guest('ana')]);
    const gate: { release: (list: OpenGuest[]) => void } = { release: () => undefined };
    t.repository.open.mockImplementationOnce(
      () => new Promise<OpenGuest[]>((resolve) => (gate.release = resolve)),
    );
    const slow = t.service.current(STREAM);
    // A turn ends while the slow read is under way.
    await t.service.endTurn(STREAM, 'ana', 'left', NOW);
    gate.release([guest('ana')]);
    expect(await slow).toEqual([guest('ana')]);
    // The old list was not kept: this one asks again.
    expect(await t.service.current(STREAM)).toEqual([]);
  });

  it('a Live that is over keeps nothing for a late read', async () => {
    const t = setup([guest('ana')]);
    t.service.forget(STREAM);
    await t.service.current(STREAM);
    await t.service.current(STREAM);
    expect(t.repository.open).toHaveBeenCalledTimes(2);
  });

  it('"off" reads the database: a list kept before does not decide it', async () => {
    const t = setup([guest('ana')]);
    await t.service.current(STREAM);
    t.state.open = [];
    expect(await t.service.endTurnById(STREAM, 'row-ana', 'off', NOW)).toBe(false);
  });
});

describe('SwipeLiveGuestService: the host and the guests', () => {
  it('a host who joins (or is found by the reconcile) without the permission gets it, when there are guests', async () => {
    const t = setup([guest('ana')]);
    await t.service.hostJoined(STREAM);
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(
      STREAM,
      'h_host',
      expect.objectContaining({ permission: expect.objectContaining({ canSubscribe: true }) }),
    );
    t.rooms.updateParticipant.mockClear();
    await t.service.reconcile({
      streamId: STREAM,
      hostIdentity: 'h_host',
      host: { identity: 'h_host', canSubscribe: false },
      participants: [{ identity: idOf('ana'), canPublish: true, tracks: 1 }],
      identityOf: idOf,
      now: NOW,
    });
    expect(t.rooms.updateParticipant).toHaveBeenCalledWith(STREAM, 'h_host', expect.anything());
    t.rooms.updateParticipant.mockClear();
    await t.service.reconcile({
      streamId: STREAM,
      hostIdentity: 'h_host',
      host: { identity: 'h_host', canSubscribe: true },
      participants: [{ identity: idOf('ana'), canPublish: true, tracks: 1 }],
      identityOf: idOf,
      now: NOW,
    });
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
  });

  it('with no guest the host is left alone', async () => {
    const t = setup([]);
    await t.service.hostJoined(STREAM);
    expect(t.rooms.updateParticipant).not.toHaveBeenCalled();
  });
});
