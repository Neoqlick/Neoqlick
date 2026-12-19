import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';

const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
const MENTION = '44444444-4444-4444-8444-444444444444';

type Sticker = { type: string; nickname?: string | null; matchId?: string };

/**
 * A mention says nothing once what made it allowed has gone: after the publish the author sees it
 * without the name, and the mentioned person sees nothing (or nothing at all when blocked).
 */
describe('Flash mentions after the publish (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    h.arrange();
    await h.clean();
    await h.prisma.swipeMatch.deleteMany({
      where: { userA: { email: { endsWith: `${h.tag}@neoqlick.test` } } },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  async function scene() {
    const author = await h.member();
    const friend = await h.member();
    const match = await h.match(author, friend);
    const flash = await h.flash(author, {
      stickers: [{ id: MENTION, type: 'MENTION', userId: friend.id, ...at }],
    });
    return { author, friend, match, flash };
  }

  const authorSees = async (author: Person, id: string) => {
    const mine = await h.mine(author);
    const item = mine.body.items.find((entry: { id: string }) => entry.id === id);
    const own = await h.open(author, id);
    return { mine: item.stickers as Sticker[], own: own.body.stickers as Sticker[] };
  };
  const friendSees = async (friend: Person, id: string) => {
    const res = await request(h.server())
      .post(`/v1/swipe/flashes/${id}/view`)
      .set(friend.auth)
      .send({ ackListed: true });
    return { status: res.status, stickers: (res.body.stickers ?? []) as Sticker[] };
  };

  it('holds while the match, the standing and the absence of a block hold', async () => {
    const { author, friend, match, flash } = await scene();
    const seen = await authorSees(author, flash.id);
    expect(seen.mine).toEqual([
      expect.objectContaining({ type: 'MENTION', nickname: friend.nickname }),
    ]);
    expect(seen.own).toEqual([
      expect.objectContaining({ type: 'MENTION', nickname: friend.nickname }),
    ]);
    const theirs = await friendSees(friend, flash.id);
    expect(theirs.stickers).toEqual([
      expect.objectContaining({ type: 'MENTION', matchId: match.id }),
    ]);
  });

  const hidden: [string, (s: Awaited<ReturnType<typeof scene>>) => Promise<unknown>][] = [
    ['an unmatch', ({ match }) => h.prisma.swipeMatch.delete({ where: { id: match.id } })],
    ['a block by the author', ({ author, friend }) => h.block(author, friend)],
    ['a block by the mentioned person', ({ author, friend }) => h.block(friend, author)],
    [
      'a suspension of the mentioned person',
      ({ friend }) =>
        h.prisma.swipeProfile.update({
          where: { userId: friend.id },
          data: { suspendedAt: new Date(), suspensionReason: 'test' },
        }),
    ],
  ];

  it.each(hidden)('after %s the author sees the sticker without a name', async (_name, change) => {
    const state = await scene();
    await change(state);
    const seen = await authorSees(state.author, state.flash.id);
    for (const stickers of [seen.mine, seen.own]) {
      expect(stickers).toEqual([{ ...at, id: MENTION, type: 'MENTION', nickname: null }]);
    }
  });

  it.each(hidden)('after %s the mentioned person sees no mention', async (name, change) => {
    const state = await scene();
    await change(state);
    const theirs = await friendSees(state.friend, state.flash.id);
    expect([name, theirs.stickers.filter((s) => s.type === 'MENTION')]).toEqual([name, []]);
    const expected = name.startsWith('a block') ? 404 : name.includes('suspension') ? 403 : 200;
    expect([name, theirs.status]).toEqual([name, expected]);
  });
});
