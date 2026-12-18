import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { boot, type Harness } from './notification-centre-harness.js';

type Member = Awaited<ReturnType<Harness['member']>>;

/**
 * What a block does to the centre: the entries between the two people go in every app and in both
 * directions, the counted ones lose what the blocked person added, a block made again takes
 * nothing off twice, nothing is written after it and a push is never sent across it.
 */
describe('Notification centre: blocks (e2e)', () => {
  let h: Harness;
  let safety: AdultSafetyService;

  beforeAll(async () => {
    h = await boot();
    await h.forget();
    safety = h.app.get(AdultSafetyService);
  });

  afterAll(async () => {
    await h.close();
  });

  const now = () => new Date();
  const entries = (who: Member) =>
    h.prisma.notification.findMany({ where: { userId: who.id }, orderBy: { createdAt: 'asc' } });
  const tell = (
    to: Member,
    app: 'CRUISING' | 'SWIPE' | 'VIDEOCHAT',
    kind: string,
    over: Record<string, unknown> = {},
  ) => h.service.create({ userId: to.id, app, kind, now: now(), ...over });

  it("removes the entries between the two in every app and both directions, and no one else's", async () => {
    const [a, b, c] = [await h.member('A'), await h.member('B'), await h.member('C')];
    await tell(a, 'CRUISING', 'MESSAGE', { actorId: b.id, data: { conversationId: randomUUID() } });
    await tell(a, 'SWIPE', 'MATCH', { actorId: b.id, data: { matchId: randomUUID() } });
    await tell(b, 'VIDEOCHAT', 'INCOMING_CALL', { actorId: a.id });
    await tell(a, 'CRUISING', 'MESSAGE', { actorId: c.id, data: { conversationId: randomUUID() } });
    await tell(a, 'CRUISING', 'MEDIA_REMOVED');
    await safety.block(a.id, b.id, 'SWIPE');
    expect(
      (await entries(a)).map((row) => `${row.app}:${row.kind}:${row.actorId}`).toSorted(),
    ).toEqual([`CRUISING:MESSAGE:${c.id}`, 'CRUISING:MEDIA_REMOVED:null'].toSorted());
    expect(await entries(b)).toHaveLength(0);
  });

  it("lets the blocked person's share of a counted entry go and keeps the rest", async () => {
    const [a, b, c] = [
      await h.member('Recount'),
      await h.member('Blocked'),
      await h.member('Other'),
    ];
    // A is told of 5 winks in the last days: 3 of them from B, 2 from C.
    for (const [sender, n] of [
      [b, 3],
      [c, 2],
    ] as const) {
      for (let i = 0; i < n; i += 1) {
        await h.prisma.cruisingWink.create({ data: { senderId: sender.id, recipientId: a.id } });
      }
    }
    await tell(a, 'CRUISING', 'WINK', { data: { count: 5 } });
    // And of two profile visits on one day, one of them B's.
    const day = new Date(Date.UTC(2026, 11, 18));
    for (const viewer of [b, c]) {
      await h.prisma.cruisingProfileView.create({
        data: { viewerId: viewer.id, viewedId: a.id, day },
      });
    }
    await tell(a, 'CRUISING', 'VISITS', { data: { count: 2 }, now: day });
    await safety.block(a.id, b.id, 'CRUISING');
    const after = await entries(a);
    expect(after.find((row) => row.kind === 'WINK')?.data).toEqual({ count: 2 });
    expect(after.find((row) => row.kind === 'VISITS')?.data).toEqual({ count: 1 });
  });

  it('deletes a counted entry that reaches zero', async () => {
    const [a, b] = [await h.member('Zero'), await h.member('Only')];
    await h.prisma.cruisingWink.create({ data: { senderId: b.id, recipientId: a.id } });
    await tell(a, 'CRUISING', 'WINK', { data: { count: 1 } });
    await safety.block(a.id, b.id, 'CRUISING');
    expect(await entries(a)).toHaveLength(0);
  });

  it('takes nothing off twice when the block is made again, or the other person already made one', async () => {
    const [a, b, c] = [await h.member('Again'), await h.member('Twice'), await h.member('Third')];
    for (const [sender, n] of [
      [b, 2],
      [c, 3],
    ] as const) {
      for (let i = 0; i < n; i += 1) {
        await h.prisma.cruisingWink.create({ data: { senderId: sender.id, recipientId: a.id } });
      }
    }
    await tell(a, 'CRUISING', 'WINK', { data: { count: 5 } });
    await safety.block(a.id, b.id, 'CRUISING');
    expect((await entries(a))[0]!.data).toEqual({ count: 3 });
    // The same block again: nothing more goes.
    await safety.block(a.id, b.id, 'CRUISING');
    expect((await entries(a))[0]!.data).toEqual({ count: 3 });
    // And the other person blocking the first now (the pair is already tied) takes nothing either.
    await safety.block(b.id, a.id, 'SWIPE');
    expect((await entries(a))[0]!.data).toEqual({ count: 3 });
  });

  it('writes nothing for a blocked pair afterwards, in any app, whoever blocked', async () => {
    const [a, b] = [await h.member('Quiet'), await h.member('Noisy')];
    await safety.block(a.id, b.id, 'VIDEOCHAT');
    for (const [to, from] of [
      [a, b],
      [b, a],
    ] as const) {
      expect(
        await tell(to, 'CRUISING', 'MESSAGE', {
          actorId: from.id,
          data: { conversationId: randomUUID() },
        }),
      ).toMatchObject({ outcome: 'skipped' });
      expect(await tell(to, 'SWIPE', 'LOVED', { actorId: from.id })).toMatchObject({
        outcome: 'skipped',
      });
    }
    expect(await entries(a)).toHaveLength(0);
    expect(await entries(b)).toHaveLength(0);
    // Lifting the block restores nothing, and new entries are written again.
    await safety.unblock(a.id, b.id);
    expect(await tell(a, 'SWIPE', 'LOVED', { actorId: b.id })).toMatchObject({
      outcome: 'created',
    });
  });

  it('is gone with the account: a deleted person leaves no entry about them or from them', async () => {
    const [a, b] = [await h.member('Stay'), await h.member('Leave')];
    await tell(a, 'SWIPE', 'LOVED', { actorId: b.id });
    await tell(b, 'SWIPE', 'LOVED', { actorId: a.id });
    await h.prisma.user.delete({ where: { id: b.id } });
    expect(await entries(a)).toHaveLength(0);
  });

  it('never leaves an entry behind when the block and the entry race', async () => {
    for (let round = 0; round < 8; round += 1) {
      const [a, b] = [await h.member(`RaceA${round}`), await h.member(`RaceB${round}`)];
      await Promise.all([
        safety.block(a.id, b.id, 'CRUISING'),
        tell(a, 'CRUISING', 'MESSAGE', { actorId: b.id, data: { conversationId: randomUUID() } }),
        tell(b, 'SWIPE', 'LOVED', { actorId: a.id }),
      ]);
      expect(await entries(a), `round ${round}`).toHaveLength(0);
      expect(await entries(b), `round ${round}`).toHaveLength(0);
    }
  });
});
