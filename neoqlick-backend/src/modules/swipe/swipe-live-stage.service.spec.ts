import { describe, expect, it, vi } from 'vitest';
import type { OpenGuest } from './swipe-live-guest.repository.js';
import type { GuestEvent, SwipeLiveGuestService } from './swipe-live-guest.service.js';
import {
  StageError,
  SwipeLiveStageService,
  type StagePerson,
  type StageRoomView,
} from './swipe-live-stage.service.js';

const STREAM = 'stream-1';

const person = (userId: string, over: Partial<StagePerson> = {}): StagePerson => ({
  userId,
  nickname: userId,
  verified: false,
  isHost: false,
  v3: true,
  socketId: `sock-${userId}`,
  blockedWith: undefined,
  ...over,
});

function setup(people: StagePerson[], guests: OpenGuest[] = [], onSfu = true) {
  const sent: { to: string; message: Record<string, unknown> }[] = [];
  const state = { guests };
  const listening: { run: (event: GuestEvent) => void } = { run: () => undefined };
  const guestService = {
    onEvent: vi.fn((l: (event: GuestEvent) => void) => {
      listening.run = l;
    }),
    current: vi.fn(async () => state.guests),
    go: vi.fn(),
    endTurn: vi.fn(async () => true),
    endTurnById: vi.fn(async () => true),
    isOnCamera: vi.fn(async (_s: string, userId: string) =>
      state.guests.some((g) => g.userId === userId),
    ),
  };
  const stage = new SwipeLiveStageService(guestService as unknown as SwipeLiveGuestService);
  const view: StageRoomView = {
    streamId: STREAM,
    hostUserId: 'host',
    onSfu,
    people: () => people,
    commentAuthor: (id) => (id === 'c1' ? 'ana' : null),
    learn: async () => undefined,
    send: (to, message) => sent.push({ to, message }),
  };
  const remove = vi.fn();
  stage.attach({ room: () => view, remove });
  stage.hostJoined(view, true);
  for (const p of people) stage.bind(view, p.userId, p.socketId);
  const to = (userId: string, type: string) =>
    sent.filter((s) => s.to === userId && s.message.type === type).map((s) => s.message);
  return {
    stage,
    view,
    sent,
    to,
    guestService,
    state,
    remove,
    emit: (e: GuestEvent) => listening.run(e),
  };
}

const HOST = person('host', { isHost: true });
const guestRow = (userId: string, slot = 1): OpenGuest =>
  ({ id: `row-${userId}`, userId, nickname: userId, verified: false, slot }) as OpenGuest;

describe('SwipeLiveStageService', () => {
  it('a viewer asks, the host sees it with the id of the viewer\'s socket and the viewer reads "asking"', async () => {
    const t = setup([HOST, person('ana')]);
    await t.stage.handle(t.view, person('ana'), { type: 'guest-ask' });
    expect(t.to('ana', 'guest-you').at(-1)).toMatchObject({ state: 'asking' });
    expect(t.to('host', 'guest-asks').at(-1)).toMatchObject({
      asks: [{ viewerId: 'sock-ana', nickname: 'ana' }],
      more: 0,
    });
  });

  it('a host that did not speak protocol 3 has a closed stage: GUEST_REFUSED, and with 3 on camera GUEST_FULL', async () => {
    const t = setup([HOST, person('ana')]);
    t.stage.hostJoined(t.view, false);
    await expect(t.stage.handle(t.view, person('ana'), { type: 'guest-ask' })).rejects.toEqual(
      new StageError('GUEST_REFUSED'),
    );
    t.stage.hostJoined(t.view, true);
    t.state.guests = [guestRow('a'), guestRow('b', 2), guestRow('c', 3)];
    await expect(t.stage.handle(t.view, person('ana'), { type: 'guest-ask' })).rejects.toEqual(
      new StageError('GUEST_FULL'),
    );
  });

  it('a mesh Live has no stage', async () => {
    const t = setup([HOST, person('ana')], [], false);
    await expect(
      t.stage.handle(t.view, person('ana'), { type: 'guest-ask' }),
    ).rejects.toBeInstanceOf(StageError);
  });

  it('a page of an older protocol is never invited, and says nothing of why', async () => {
    const old = person('ana', { v3: false });
    const t = setup([HOST, old]);
    await expect(
      t.stage.handle(t.view, HOST, { type: 'guest-invite', viewerId: 'sock-ana' }),
    ).rejects.toEqual(new StageError('GUEST_REFUSED'));
  });

  it('an invitation to the author of a comment that is gone is COMMENT_GONE', async () => {
    const t = setup([HOST, person('ana')]);
    await expect(
      t.stage.handle(t.view, HOST, { type: 'guest-invite', commentId: 'nope' }),
    ).rejects.toEqual(new StageError('COMMENT_GONE'));
    await t.stage.handle(t.view, HOST, { type: 'guest-invite', commentId: 'c1' });
    expect(t.to('ana', 'guest-you').at(-1)).toMatchObject({ state: 'invited' });
  });

  it('an invitation to somebody with a block with a person on camera is refused without a cause', async () => {
    const ana = person('ana', { blockedWith: new Set(['g1']) });
    const t = setup([HOST, ana], [guestRow('g1')]);
    await expect(
      t.stage.handle(t.view, HOST, { type: 'guest-invite', viewerId: 'sock-ana' }),
    ).rejects.toEqual(new StageError('GUEST_REFUSED'));
    expect(t.to('ana', 'guest-you')).toEqual([]);
  });

  it("nobody learns of a guest they have a block with: the list of guests leaves them out, and the host's has the viewer id", async () => {
    const ana = person('ana', { blockedWith: new Set(['g1']) });
    const bob = person('bob');
    const t = setup([HOST, ana, bob], [guestRow('g1'), guestRow('g2', 2)]);
    t.emit({ kind: 'changed', streamId: STREAM } as GuestEvent);
    await new Promise((r) => setImmediate(r));
    const names = (userId: string) =>
      (t.to(userId, 'guests').at(-1)!.on as { nickname: string }[]).map((g) => g.nickname);
    expect(names('ana')).toEqual(['g2']);
    expect(names('bob')).toEqual(['g1', 'g2']);
    expect((t.to('bob', 'guests').at(-1)!.on as object[])[0]).not.toHaveProperty('viewerId');
    expect((t.to('host', 'guests').at(-1)!.on as object[])[0]).toHaveProperty('viewerId');
  });

  it('a page of protocol 2 gets no message of the stage', async () => {
    const old = person('ana', { v3: false });
    const t = setup([HOST, old], [guestRow('g1')]);
    t.emit({ kind: 'changed', streamId: STREAM } as GuestEvent);
    await new Promise((r) => setImmediate(r));
    expect(t.sent.filter((s) => s.to === 'ana')).toEqual([]);
  });

  it('a person who leaves the room loses their request and the host is told', async () => {
    const t = setup([HOST, person('ana')]);
    await t.stage.handle(t.view, person('ana'), { type: 'guest-ask' });
    t.stage.personLeft(t.view, 'ana');
    expect(t.to('host', 'guest-asks').at(-1)).toMatchObject({ asks: [] });
  });

  it('a guest event "remove" closes the person\'s sockets through the gateway', () => {
    const t = setup([HOST, person('ana')]);
    t.emit({ kind: 'remove', streamId: STREAM, userId: 'ana', reason: 'blocked' } as GuestEvent);
    expect(t.remove).toHaveBeenCalledWith(STREAM, 'ana', 'blocked');
  });

  it('only the host invites, accepts, declines or takes somebody off camera', async () => {
    const t = setup([HOST, person('ana')]);
    await t.stage.handle(t.view, person('ana'), { type: 'guest-off', id: 'row-1' });
    await t.stage.handle(t.view, person('ana'), { type: 'guest-invite', viewerId: 'sock-ana' });
    expect(t.guestService.endTurn).not.toHaveBeenCalled();
    expect(t.to('ana', 'guest-you')).toEqual([]);
  });

  it('a second "go live" from somebody on camera answers that they are, and asks the service nothing', async () => {
    const t = setup([HOST, person('ana')], [guestRow('ana')]);
    await t.stage.handle(t.view, person('ana'), { type: 'guest-go' });
    expect(t.to('ana', 'guest-you').at(-1)).toMatchObject({ state: 'guest' });
    expect(t.guestService.go).not.toHaveBeenCalled();
  });

  it('"back" ends the turn where it is closed; with no turn it only drops an offer', async () => {
    const t = setup([HOST, person('ana')]);
    t.guestService.endTurn.mockResolvedValue(false);
    await t.stage.handle(t.view, person('ana'), { type: 'guest-back' });
    expect(t.guestService.endTurn).toHaveBeenCalledWith(STREAM, 'ana', 'left');
    expect(t.to('ana', 'guest-you')).toEqual([]);
  });

  it('a guest whose chat drops or comes back: the host gets the list again, with viewerId null meanwhile', async () => {
    const people = [HOST, person('ana')];
    const t = setup(people, [guestRow('ana')]);
    people.splice(1, 1);
    t.stage.personLeft(t.view, 'ana');
    await new Promise((r) => setImmediate(r));
    const dropped = t.to('host', 'guests').at(-1)!.on as { viewerId: string | null }[];
    expect(dropped[0]!.viewerId).toBeNull();
    people.push(person('ana'));
    t.stage.bind(t.view, 'ana', 'sock-new');
    await new Promise((r) => setImmediate(r));
    const back = t.to('host', 'guests').at(-1)!.on as { viewerId: string | null }[];
    expect(back[0]!.viewerId).toBe('sock-new');
  });

  it('a person who is no guest leaving sends the host nothing', async () => {
    const t = setup([HOST, person('ana')]);
    await new Promise((r) => setImmediate(r));
    const before = t.to('host', 'guests').length;
    t.stage.personLeft(t.view, 'ana');
    await new Promise((r) => setImmediate(r));
    expect(t.to('host', 'guests')).toHaveLength(before);
  });

  it('watching another Live ends the turn here, as "left"', () => {
    const t = setup([HOST, person('ana')], [guestRow('ana')]);
    t.stage.movedAway(STREAM, 'ana');
    expect(t.guestService.endTurn).toHaveBeenCalledWith(STREAM, 'ana', 'left');
  });

  it('a page that joined while the list was the same one gets nothing again; a changed list is read and sent', async () => {
    const t = setup([HOST, person('ana')]);
    await new Promise((r) => setImmediate(r));
    const seen = await t.stage.preload(STREAM);
    const before = t.to('ana', 'guests').length;
    await t.stage.refreshIfStale(t.view, person('ana'), seen);
    expect(t.to('ana', 'guests')).toHaveLength(before);
    t.state.guests = [guestRow('g1')];
    await t.stage.refreshIfStale(t.view, person('ana'), seen);
    expect(t.to('ana', 'guests')).toHaveLength(before + 1);
  });

  it('a room that is over makes no memory again for a late message', async () => {
    const t = setup([HOST, person('ana')]);
    t.stage.roomClosed(STREAM);
    t.stage.bind(t.view, 'ana', 'sock-late');
    await t.stage.handle(t.view, person('ana'), { type: 'guest-ask' }).catch(() => undefined);
    expect((t.stage as unknown as { rooms: Map<string, unknown> }).rooms.size).toBe(0);
  });
});
