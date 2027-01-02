import { describe, expect, it, vi } from 'vitest';
import { SwipeService } from './swipe.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const ME = 'me';
const PARTNER = 'partner';
const MATCH = 'match-1';
const NOW = new Date('2026-12-24T12:00:00Z');

const message = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  matchId: MATCH,
  senderId: PARTNER,
  text: 'hi',
  createdAt: new Date(NOW.getTime() - 1000),
  flashReply: false,
  liveId: null,
  liveShare: false,
  ...over,
});

const other = () => ({}) as never;

function setup(profile: Record<string, unknown> | null = null) {
  const repository = {
    findProfile: vi.fn(async () =>
      profile === null
        ? {
            userId: ME,
            termsVersion: SWIPE_TERMS_VERSION,
            suspendedAt: null,
            suspendedUntil: null,
          }
        : profile,
    ),
    findMatch: vi.fn(async () => ({ id: MATCH, userAId: ME, userBId: PARTNER })),
    isBlockedEitherWay: vi.fn(async () => false),
    messages: vi.fn(async () => [] as ReturnType<typeof message>[]),
    recentShares: vi.fn(async () => [] as { id: string; liveId: string | null }[]),
    markRead: vi.fn(async () => undefined),
    messageCounts: vi.fn(async () => new Map<string, number>()),
    addMessage: vi.fn(
      async (
        _m: unknown,
        senderId: string,
        text: string,
        now: Date,
        _r: unknown,
        liveId?: string,
      ) =>
        message('new', {
          senderId,
          text,
          createdAt: now,
          liveId: liveId ?? null,
          liveShare: liveId !== undefined,
        }),
    ),
    lastMessages: vi.fn(async () => [] as ReturnType<typeof message>[]),
    countReportsSince: vi.fn(async () => 0),
    createReport: vi.fn(async (_data: { transcript: unknown[] }) => ({ id: 'report-1' })),
  };
  const push = { readMatch: vi.fn(async () => undefined), notify: vi.fn(async () => undefined) };
  const live = {
    mayShare: vi.fn(async () => true),
    shareCards: vi.fn(async () => new Map()),
  };
  const safety = { block: vi.fn(async () => undefined) };
  const service = new SwipeService(
    repository as never,
    other(),
    other(),
    other(),
    push as never,
    { isTest: true } as never,
    other(),
    safety as never,
    other(),
    other(),
    other(),
    live as never,
    other(),
    other(),
    other(),
    other(),
    other(),
    other(),
    other(),
    other(),
    other(),
    other(),
  );
  return { service, repository, push, live, safety };
}

describe('sharing a Live in a chat: the message', () => {
  it('saves a share with an empty text, notifies as a message and returns it as a share', async () => {
    const t = setup();
    const sent = await t.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'live-1' });
    expect(t.live.mayShare).toHaveBeenCalledWith(ME, 'live-1', NOW);
    expect(t.repository.addMessage).toHaveBeenCalledWith(
      expect.anything(),
      ME,
      '',
      NOW,
      undefined,
      'live-1',
    );
    expect(sent).toEqual({
      id: 'new',
      mine: true,
      text: '',
      createdAt: NOW.toISOString(),
      flashReply: false,
      liveShare: true,
    });
    expect(t.push.notify).toHaveBeenCalledWith(
      PARTNER,
      ME,
      'MESSAGE',
      { matchId: MATCH },
      expect.anything(),
    );
  });

  it('answers the one 404 for a Live the sender may not share, and saves nothing', async () => {
    const t = setup();
    t.live.mayShare.mockResolvedValue(false);
    await expect(
      t.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'live-1' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(t.repository.addMessage).not.toHaveBeenCalled();
    expect(t.push.notify).not.toHaveBeenCalled();
  });

  it('answers the same 404 when the Live went while the message was saved', async () => {
    const t = setup();
    t.repository.addMessage.mockResolvedValueOnce('LIVE_GONE' as never);
    await expect(
      t.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'live-1' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(t.push.notify).not.toHaveBeenCalled();
  });

  it('keeps the chat’s own checks first: standing, match and block, before the Live is looked at', async () => {
    const stranger = setup({ termsVersion: 'old' });
    await expect(
      stranger.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'l' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(stranger.live.mayShare).not.toHaveBeenCalled();

    const blocked = setup();
    blocked.repository.isBlockedEitherWay.mockResolvedValue(true);
    await expect(
      blocked.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'l' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(blocked.live.mayShare).not.toHaveBeenCalled();

    const notMine = setup();
    notMine.repository.findMatch.mockResolvedValue({ id: MATCH, userAId: 'a', userBId: 'b' });
    await expect(
      notMine.service.sendMessage(ME, MATCH, '', NOW, undefined, { liveId: 'l' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(notMine.live.mayShare).not.toHaveBeenCalled();
  });

  it('a plain message asks nothing about Lives and is not a share', async () => {
    const t = setup();
    const sent = await t.service.sendMessage(ME, MATCH, 'hello', NOW);
    expect(t.live.mayShare).not.toHaveBeenCalled();
    expect(sent).toMatchObject({ text: 'hello', liveShare: false });
  });
});

describe('sharing a Live in a chat: the page of messages and its cards', () => {
  it('has a card for every share, in order, with unavailable for a share whose Live row is gone', async () => {
    const t = setup();
    t.repository.messages.mockResolvedValue([
      message('m1'),
      message('s1', { text: '', liveShare: true, liveId: 'live-a' }),
      message('s2', { text: '', liveShare: true, liveId: 'live-b' }),
      message('s3', { text: '', liveShare: true, liveId: null }),
      message('s4', { text: '', liveShare: true, senderId: ME, liveId: 'live-a' }),
    ]);
    t.live.shareCards.mockResolvedValue(
      new Map([
        ['live-a', { state: 'ended', live: { host: { nickname: 'ana' } } }],
        ['live-b', { state: 'unavailable' }],
      ]) as never,
    );
    const page = await t.service.messages(ME, MATCH, undefined, NOW);
    expect(page.items.map((item) => [item.id, item.liveShare, item.text])).toEqual([
      ['m1', false, 'hi'],
      ['s1', true, ''],
      ['s2', true, ''],
      ['s3', true, ''],
      ['s4', true, ''],
    ]);
    expect(page.cards).toEqual([
      { messageId: 's1', state: 'ended', live: { host: { nickname: 'ana' } } },
      { messageId: 's2', state: 'unavailable' },
      { messageId: 's3', state: 'unavailable' },
      { messageId: 's4', state: 'ended', live: { host: { nickname: 'ana' } } },
    ]);
    // One batch for all of them, with each Live once (the Live of a null id is never asked for).
    expect(t.live.shareCards).toHaveBeenCalledTimes(1);
    expect(t.live.shareCards).toHaveBeenCalledWith(ME, ['live-a', 'live-b', 'live-a'], NOW);
    expect(t.repository.recentShares).not.toHaveBeenCalled();
  });

  it('a page of what is new still carries the cards of the shares among the last 100', async () => {
    const t = setup();
    t.repository.messages.mockResolvedValue([message('m9')]);
    t.repository.recentShares.mockResolvedValue([{ id: 's1', liveId: 'live-a' }]);
    t.live.shareCards.mockResolvedValue(new Map([['live-a', { state: 'unavailable' }]]) as never);
    const page = await t.service.messages(ME, MATCH, NOW.toISOString(), NOW);
    expect(page.items).toHaveLength(1);
    expect(page.cards).toEqual([{ messageId: 's1', state: 'unavailable' }]);
  });

  it('has no cards, and no read, when there is no share', async () => {
    const t = setup();
    t.repository.messages.mockResolvedValue([message('m1')]);
    const page = await t.service.messages(ME, MATCH, undefined, NOW);
    expect(page.cards).toEqual([]);
    expect(t.live.shareCards).toHaveBeenCalledWith(ME, [], NOW);
  });
});

describe('sharing a Live in a chat: what is written about a share', () => {
  it('a chat report marks the share in its transcript instead of leaving an empty line', async () => {
    const t = setup();
    t.repository.lastMessages.mockResolvedValue([
      message('m1', { text: 'hello', senderId: ME }),
      message('s1', { text: '', liveShare: true, liveId: 'live-a' }),
    ]);
    await t.service.report(ME, { matchId: MATCH, reason: 'SPAM' } as never, NOW);
    const saved = t.repository.createReport.mock.calls[0]![0];
    expect(saved.transcript).toEqual([
      { from: 'reporter', text: 'hello', at: expect.any(String) },
      { from: 'reported', text: '', at: expect.any(String), liveShare: true },
    ]);
    expect(JSON.stringify(saved)).not.toContain('live-a');
  });

  it('the last message of a match says it is a share', async () => {
    const t = setup();
    (t.repository as Record<string, unknown>).matchesOf = vi.fn(async () => [
      {
        id: MATCH,
        userAId: ME,
        userBId: PARTNER,
        userA: { id: ME, swipeProfile: null, adultVerification: null },
        userB: { id: PARTNER, swipeProfile: { nickname: 'p' }, adultVerification: null },
        messages: [{ text: '', senderId: PARTNER, createdAt: NOW, liveShare: true }],
        readAAt: null,
        readBAt: null,
        safetyUntil: null,
        createdAt: NOW,
      },
    ]) as never;
    Object.assign(t.repository, {
      blockedPeople: vi.fn(async () => new Set()),
      firstLivePhotos: vi.fn(async () => new Map()),
      albumCounts: vi.fn(async () => new Map()),
      countMessagesFrom: vi.fn(async () => 1),
      // A shared Live is a card, not something written: the repository does not count it.
      bothWrote: vi.fn(async () => new Set<string>()),
    });
    (t.live as Record<string, unknown>).liveIdsFor = vi.fn(async () => new Map());
    const [match] = await t.service.matches(ME, NOW);
    expect(match!.canCall).toBe(false);
    expect(match!.lastMessage).toEqual({
      text: '',
      mine: false,
      at: NOW.toISOString(),
      liveShare: true,
    });
    expect(match!.unread).toBe(1);
  });
});

describe('a match and a video call', () => {
  it('can be called from only once both people have written in it', async () => {
    const t = setup();
    (t.repository as Record<string, unknown>).matchesOf = vi.fn(async () => [
      {
        id: MATCH,
        userAId: ME,
        userBId: PARTNER,
        userA: { id: ME, swipeProfile: null, adultVerification: null },
        userB: { id: PARTNER, swipeProfile: { nickname: 'p' }, adultVerification: null },
        messages: [],
        readAAt: null,
        readBAt: null,
        safetyUntil: null,
        createdAt: NOW,
      },
    ]) as never;
    const bothWrote = vi.fn(async () => new Set([MATCH]));
    Object.assign(t.repository, {
      blockedPeople: vi.fn(async () => new Set()),
      firstLivePhotos: vi.fn(async () => new Map()),
      albumCounts: vi.fn(async () => new Map()),
      countMessagesFrom: vi.fn(async () => 0),
      bothWrote,
    });
    (t.live as Record<string, unknown>).liveIdsFor = vi.fn(async () => new Map());
    const [match] = await t.service.matches(ME, NOW);
    expect(bothWrote).toHaveBeenCalledWith([MATCH]);
    expect(match!.canCall).toBe(true);
  });
});
