import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { lockPair } from '../src/modules/adult/pair-lock.js';
import { deleteUserRecomputingRatings } from '../src/modules/cruising/cruising.repository.js';
import { detachAccountCases } from '../src/modules/swipe/swipe-held-cases.repository.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';
import { smoothJpeg } from './flash-fixtures.js';

/** A request starts only when somebody waits for it: the barrier needs it running. */
const start = async <T>(call: PromiseLike<T>): Promise<T> => call.then((res) => res);

const at = { x: 0.4, y: 0.4, scale: 1, rotation: 0 };

const mentionOf = (who: Person) => ({
  id: '33333333-3333-4333-8333-333333333333',
  type: 'MENTION',
  nickname: who.nickname,
  ...at,
});

/** The stored form of a mention: the id, never the name. */
const storedMention = (who: Person) => ({
  id: '33333333-3333-4333-8333-333333333333',
  type: 'MENTION',
  userId: who.id,
  ...at,
});

/**
 * The races of a publish that mentions somebody, with real transactions. A transaction holds the
 * lock a request in flight would hold, the publish waits for it (a barrier read from
 * `pg_stat_activity`, no clock), and then it is let go: the publish must have read the match, the
 * blocks and the standing again under its own locks.
 */
describe('Flash composer: a publish with a mention against the others (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    await h.clean();
  });
  afterAll(async () => {
    await h?.close();
  });

  const publishMentioning = async (author: Person, mentioned: Person) =>
    request(h.server())
      .post('/v1/swipe/flashes')
      .set(author.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK')
      .field('stickers', JSON.stringify([mentionOf(mentioned)]))
      .attach('file', await smoothJpeg(2), { filename: 'f.jpg', contentType: 'image/jpeg' });

  const files = async () => (await h.storage.list()).length;

  const settle = [
    [
      'the author blocks the person',
      (tx: Prisma.TransactionClient, a: Person, b: Person) =>
        tx.swipeBlock.create({ data: { blockerId: a.id, blockedId: b.id } }),
    ],
    [
      'the person blocks the author',
      (tx: Prisma.TransactionClient, a: Person, b: Person) =>
        tx.swipeBlock.create({ data: { blockerId: b.id, blockedId: a.id } }),
    ],
    [
      'the match is lost',
      (tx: Prisma.TransactionClient, a: Person, b: Person) =>
        tx.swipeMatch.deleteMany({
          where: a.id < b.id ? { userAId: a.id, userBId: b.id } : { userAId: b.id, userBId: a.id },
        }),
    ],
    [
      'the person loses their standing',
      (tx: Prisma.TransactionClient, _a: Person, b: Person) =>
        tx.swipeProfile.update({
          where: { userId: b.id },
          data: { suspendedAt: new Date(), suspensionReason: 'test' },
        }),
    ],
    [
      'the person deletes the account',
      (tx: Prisma.TransactionClient, _a: Person, b: Person) =>
        tx.user.delete({ where: { id: b.id } }),
    ],
  ] as const;

  describe.each(settle)('while the pair is held and %s', (_name, change) => {
    it('the publish that waits for the pair is refused with MENTION_INVALID and leaves nothing', async () => {
      const author = await h.member();
      const friend = await h.member();
      await h.match(author, friend);
      // The change is made inside the transaction that holds the pair, and not yet visible: the
      // early read of the publish passes, the read under its own locks must not.
      const held = await h.holdPair(author.id, friend.id, async (tx) => {
        await change(tx, author, friend);
      });
      const publishing = start(publishMentioning(author, friend));
      await h.waiting(1);
      held.release();
      await held.finished;
      const res = await publishing;
      expect([res.status, res.body.code]).toEqual([400, 'MENTION_INVALID']);
      expect(await h.prisma.swipeFlash.count({ where: { ownerId: author.id } })).toBe(0);
      expect(await files()).toBe(0);
    });
  });

  it('a publish that holds the pair first commits, and the block that waits for it follows', async () => {
    const author = await h.member();
    const friend = await h.member();
    await h.match(author, friend);
    // The publish takes the pair, the accounts and then the author's profile: that one is held.
    const held = await h.hold(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${author.id}::uuid FOR UPDATE`;
    });
    const publishing = start(publishMentioning(author, friend));
    await h.waiting(1);
    const blocking = h.prisma.$transaction(async (tx) => {
      await lockPair(tx, author.id, friend.id);
      await tx.swipeBlock.create({ data: { blockerId: friend.id, blockedId: author.id } });
    });
    await h.waiting(2);
    held.release();
    await held.finished;
    const res = await publishing;
    await blocking;
    expect(res.status).toBe(201);
    // It was made before the block: the mention is stored, and the author's list no longer names it.
    const row = await h.prisma.swipeFlash.findFirstOrThrow({ where: { ownerId: author.id } });
    expect(JSON.stringify(row.stickers)).toContain(friend.id);
    const mine = await h.mine(author);
    const item = mine.body.items.find((entry: { id: string }) => entry.id === row.id);
    expect(item.stickers).toHaveLength(1);
    expect(item.stickers[0].nickname).toBeNull();
    expect(JSON.stringify(item.stickers)).not.toContain(friend.id);
  });

  describe('two people who mention each other and are deleted at the same time', () => {
    it('both finish when one of the two Flashes is held and each deletion arrives while the other waits', async () => {
      const a = await h.member();
      const b = await h.member();
      const flashA = await h.flash(a, { stickers: [storedMention(b)] });
      const flashB = await h.flash(b, { stickers: [storedMention(a)] });
      // A third transaction holds the Flash with the higher id. If each deletion took its own Flash
      // first and the other's after, the owner of the higher id would hold it while it waits for the
      // lower one, and the owner of the lower id would wait for the higher one: a deadlock once the
      // third lets go. Taken in id order in one statement, one waits behind the other.
      const [low, high] = [flashA, flashB].toSorted((x, y) => (x.id < y.id ? -1 : 1));
      const highOwner = high!.ownerId === a.id ? a : b;
      const lowOwner = highOwner === a ? b : a;
      expect(low!.ownerId).toBe(lowOwner.id);
      const held = await h.holdFlash(high!.id);
      const first = deleteUserRecomputingRatings(h.prisma, highOwner.id, (tx) =>
        detachAccountCases(tx, highOwner.id, new Date()),
      );
      await h.waiting(1);
      const second = deleteUserRecomputingRatings(h.prisma, lowOwner.id, (tx) =>
        detachAccountCases(tx, lowOwner.id, new Date()),
      );
      await h.waiting(2);
      held.release();
      await held.finished;
      await Promise.all([first, second]);
      expect(await h.prisma.user.count({ where: { id: { in: [a.id, b.id] } } })).toBe(0);
      expect(
        await h.prisma.swipeFlash.count({ where: { id: { in: [flashA.id, flashB.id] } } }),
      ).toBe(0);
    });
  });
});
