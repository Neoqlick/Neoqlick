import { NotFoundException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lockAccounts } from '../src/modules/adult/pair-lock.js';
import { boot, type Harness, type Person } from './votes-harness.js';

/**
 * The races of the person votes, with real transactions. Each one holds a lock the way another
 * request in flight would (a barrier on the lock, read from `pg_stat_activity`), starts the
 * requests, waits until they are all waiting for it, and lets them go: no clock decides anything.
 * The requests queue for the pair's lock in the order they were started.
 */
describe('Swipe person votes: races (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
  });

  afterAll(async () => {
    await h.close();
  });

  function notices() {
    const spy = vi.spyOn(
      h.swipe as unknown as { notifyUser: (...args: unknown[]) => unknown },
      'notifyUser',
    );
    return (kind: string) => spy.mock.calls.filter((call) => call[1] === kind).length;
  }

  async function couple() {
    const a = await h.member('Ana');
    const b = await h.member('Bea');
    return { a, b, photoA: await h.photo(a.id), photoB: await h.photo(b.id) };
  }

  /** A couple where A already liked B. */
  async function likedByA() {
    const { a, b, photoA, photoB } = await couple();
    await h.swipe.vote(a.id, photoB.id, true);
    return { a, b, photoA, photoB };
  }

  /** A couple where B already liked A. */
  async function likedByB() {
    const { a, b, photoA, photoB } = await couple();
    await h.prisma.swipePersonVote.create({ data: { voterId: b.id, ownerId: a.id, like: true } });
    return { a, b, photoA, photoB };
  }

  /** A deletion in flight: the account row is locked until `release()`. */
  async function deleting(userId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = h.prisma.$transaction(
      async (tx) => {
        await tx.user.delete({ where: { id: userId } });
        held();
        await gate;
      },
      { timeout: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  const matches = (a: Person, b: Person) =>
    h.prisma.swipeMatch.count({
      where: {
        OR: [
          { userAId: a.id, userBId: b.id },
          { userAId: b.id, userBId: a.id },
        ],
      },
    });

  describe('vote against vote', () => {
    it('both like at the same instant: one match, told once, both rows say so', async () => {
      for (let round = 0; round < 4; round += 1) {
        const { a, b, photoA, photoB } = await couple();
        const told = notices();
        const before = told('match');
        const lock = await h.hold(a.id, b.id);
        const first = h.swipe.vote(a.id, photoB.id, true);
        const second = h.swipe.vote(b.id, photoA.id, true);
        await h.waiting(2);
        lock.release();
        await lock.finished;
        const answers = await Promise.all([first, second]);
        expect(answers.every((answer) => answer.recorded)).toBe(true);
        expect(answers.filter((answer) => answer.match !== null)).toHaveLength(1);
        expect(await matches(a, b)).toBe(1);
        expect((await h.row(a.id, b.id))?.matchedAt).not.toBeNull();
        expect((await h.row(b.id, a.id))?.matchedAt).not.toBeNull();
        expect(told('match') - before).toBe(1);
      }
    });

    it('the same person pressing twice (two photos, two tabs): one is recorded, one row', async () => {
      const { a, b } = await couple();
      const one = await h.photo(b.id);
      const two = await h.photo(b.id);
      const lock = await h.hold(a.id, b.id);
      const votes = [h.swipe.vote(a.id, one.id, true), h.swipe.vote(a.id, two.id, false)];
      await h.waiting(2);
      lock.release();
      await lock.finished;
      const answers = await Promise.all(votes);
      expect(answers.map((answer) => answer.recorded).toSorted()).toEqual([false, true]);
      expect(
        await h.prisma.swipePersonVote.count({ where: { voterId: a.id, ownerId: b.id } }),
      ).toBe(1);
    });

    it('two votes replacing the same returned pass: one replaces it', async () => {
      const { a, b } = await couple();
      const photo = await h.photo(b.id);
      const t0 = new Date();
      await h.swipe.vote(a.id, photo.id, false, false, t0);
      const later = new Date(t0.getTime() + 31 * 24 * 60 * 60 * 1000);
      const lock = await h.hold(a.id, b.id);
      const votes = [
        h.swipe.vote(a.id, photo.id, true, false, later),
        h.swipe.vote(a.id, photo.id, true, true, later),
      ];
      await h.waiting(2);
      lock.release();
      await lock.finished;
      const answers = await Promise.all(votes);
      expect(answers.map((answer) => answer.recorded).toSorted()).toEqual([false, true]);
      // Whoever got the lock first won: the row is that vote's (a plain like, or a love).
      const winnerLoved = answers[1]!.recorded;
      expect(await h.row(a.id, b.id)).toMatchObject({
        like: true,
        superLike: winnerLoved,
        createdAt: later,
      });
    });
  });

  describe('two loves in parallel', () => {
    it('with two loves already given, of two more only one is taken', async () => {
      const voter = await h.member('Vox');
      const people = [];
      for (const label of ['P1', 'P2', 'P3', 'P4']) {
        const person = await h.member(label);
        people.push({ person, photo: await h.photo(person.id) });
      }
      await h.swipe.vote(voter.id, people[0]!.photo.id, true, true);
      await h.swipe.vote(voter.id, people[1]!.photo.id, true, true);
      // The voter's own row, as a request in flight holds it (after the pair and the accounts).
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const ready = new Promise<void>((resolve) => (held = resolve));
      const holding = h.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${voter.id}::uuid FOR UPDATE`;
          held();
          await gate;
        },
        { timeout: 60_000 },
      );
      await ready;
      const loves = [
        h.swipe.vote(voter.id, people[2]!.photo.id, true, true).then(
          () => 'taken',
          (error: { status?: number }) => error.status,
        ),
        h.swipe.vote(voter.id, people[3]!.photo.id, true, true).then(
          () => 'taken',
          (error: { status?: number }) => error.status,
        ),
      ];
      await h.waiting(2);
      release();
      await holding;
      const results = await Promise.all(loves);
      expect(results.toSorted()).toEqual([429, 'taken']);
      expect(
        await h.prisma.swipePersonVote.count({ where: { voterId: voter.id, superLike: true } }),
      ).toBe(3);
    });

    it('six at once from nothing: three are taken, three are a 429', async () => {
      const voter = await h.member('Vox');
      const photos = [];
      for (let i = 0; i < 6; i += 1) photos.push(await h.photo((await h.member(`Q${i}`)).id));
      const results = await Promise.all(
        photos.map((photo) =>
          h.swipe.vote(voter.id, photo.id, true, true).then(
            () => 'taken',
            (error: { status?: number }) => error.status,
          ),
        ),
      );
      expect(results.filter((result) => result === 'taken')).toHaveLength(3);
      expect(results.filter((result) => result === 429)).toHaveLength(3);
      expect(
        await h.prisma.swipePersonVote.count({ where: { voterId: voter.id, superLike: true } }),
      ).toBe(3);
      expect(await h.prisma.swipePersonVote.count({ where: { voterId: voter.id } })).toBe(3);
    });
  });

  describe('vote against undo', () => {
    it("undo first: no match, no like of A, B's like is stored", async () => {
      const { a, b, photoA } = await likedByA();
      const lock = await h.hold(a.id, b.id);
      const undo = h.swipe.undoVote(a.id).then(
        (result) => result,
        (error: unknown) => error,
      );
      await h.waiting(1);
      const vote = h.swipe.vote(b.id, photoA.id, true);
      await h.waiting(2);
      lock.release();
      await lock.finished;
      expect(await undo).toHaveProperty('card');
      expect(await vote).toEqual({ match: null, recorded: true });
      expect(await matches(a, b)).toBe(0);
      expect(await h.row(a.id, b.id)).toBeNull();
      expect(await h.row(b.id, a.id)).toMatchObject({ like: true, matchedAt: null });
    });

    it('vote first: the match is made and the undo is a 409', async () => {
      const { a, b, photoA } = await likedByA();
      const lock = await h.hold(a.id, b.id);
      const vote = h.swipe.vote(b.id, photoA.id, true);
      await h.waiting(1);
      const undo = h.swipe.undoVote(a.id).then(
        (result) => result,
        (error: unknown) => error,
      );
      await h.waiting(2);
      lock.release();
      await lock.finished;
      expect((await vote).match).not.toBeNull();
      expect(await undo).toMatchObject({ status: 409 });
      expect(await matches(a, b)).toBe(1);
      expect(await h.row(a.id, b.id)).toMatchObject({ like: true });
    });
  });

  describe('vote against block', () => {
    it('a block in flight: the vote is a 404 and writes nothing', async () => {
      const { a, b, photoB } = await couple();
      await h.prisma.swipePersonVote.create({ data: { voterId: b.id, ownerId: a.id, like: true } });
      const lock = await h.hold(a.id, b.id, async (tx) => {
        await tx.swipeBlock.create({ data: { blockerId: b.id, blockedId: a.id } });
      });
      const vote = h.swipe.vote(a.id, photoB.id, true).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(1);
      lock.release();
      await lock.finished;
      expect(await vote).toBeInstanceOf(NotFoundException);
      expect(await h.row(a.id, b.id)).toBeNull();
      expect(await matches(a, b)).toBe(0);
    });

    it('the vote first, then the block: the block ends the match and the rows say it was one', async () => {
      const { a, b, photoB } = await couple();
      await h.prisma.swipePersonVote.create({ data: { voterId: b.id, ownerId: a.id, like: true } });
      const lock = await h.hold(a.id, b.id);
      const vote = h.swipe.vote(a.id, photoB.id, true);
      await h.waiting(1);
      const block = h.safety.block(b.id, a.id, 'SWIPE');
      await h.waiting(2);
      lock.release();
      await lock.finished;
      expect((await vote).match).not.toBeNull();
      await block;
      expect(await matches(a, b)).toBe(0);
      expect(await h.prisma.swipeBlock.count({ where: { blockerId: b.id, blockedId: a.id } })).toBe(
        1,
      );
      expect((await h.row(a.id, b.id))?.matchedAt).not.toBeNull();
    });

    it('the block first, then the vote queued behind it: no match', async () => {
      const { a, b, photoB } = await couple();
      await h.prisma.swipePersonVote.create({ data: { voterId: b.id, ownerId: a.id, like: true } });
      const lock = await h.hold(a.id, b.id);
      const block = h.safety.block(b.id, a.id, 'SWIPE');
      await h.waiting(1);
      const vote = h.swipe.vote(a.id, photoB.id, true).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(2);
      lock.release();
      await lock.finished;
      await block;
      expect(await vote).toBeInstanceOf(NotFoundException);
      expect(await matches(a, b)).toBe(0);
      expect(await h.row(a.id, b.id)).toBeNull();
    });
  });

  describe('report against vote', () => {
    it('the vote first: the match is made, then the report marks it; the match stays', async () => {
      const { a, b, photoB } = await likedByB();
      const lock = await h.hold(a.id, b.id);
      const vote = h.swipe.vote(a.id, photoB.id, true);
      await h.waiting(1);
      const report = h.swipe.report(a.id, { photoId: photoB.id, reason: 'SPAM' });
      await h.waiting(2);
      lock.release();
      await lock.finished;
      expect((await vote).match).not.toBeNull();
      await report;
      expect(await matches(a, b)).toBe(1);
      expect(await h.row(a.id, b.id)).toMatchObject({ like: true, synthetic: false });
      expect((await h.row(a.id, b.id))?.reportedAt).not.toBeNull();
    });

    it('the report first: the vote counts as a vote already, no match, and the person never comes up', async () => {
      const { a, b, photoB } = await likedByB();
      const lock = await h.hold(a.id, b.id);
      const report = h.swipe.report(a.id, { photoId: photoB.id, reason: 'SPAM' });
      await h.waiting(1);
      const vote = h.swipe.vote(a.id, photoB.id, true);
      await h.waiting(2);
      lock.release();
      await lock.finished;
      await report;
      expect(await vote).toEqual({ match: null, recorded: false });
      expect(await matches(a, b)).toBe(0);
      expect(await h.row(a.id, b.id)).toMatchObject({ like: false, synthetic: true });
      expect((await h.row(a.id, b.id))?.reportedAt).not.toBeNull();
      expect(await h.inDeck(a, b)).toBe(false);
    });
  });

  describe('account deletion against vote', () => {
    it('the owner is deleted during the vote: a 404, no row, no match, never a 500', async () => {
      const { a, b, photoB } = await couple();
      await h.prisma.swipePersonVote.create({ data: { voterId: b.id, ownerId: a.id, like: true } });
      const deletion = await deleting(b.id);
      const vote = h.swipe.vote(a.id, photoB.id, true).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await vote).toBeInstanceOf(NotFoundException);
      expect(await h.row(a.id, b.id)).toBeNull();
      expect(await matches(a, b)).toBe(0);
    });

    it('the owner is deleted during the report of their photo: a 404, no report, no row', async () => {
      const { a, b, photoB } = await couple();
      const deletion = await deleting(b.id);
      const report = h.swipe.report(a.id, { photoId: photoB.id, reason: 'SPAM' }).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await report).toBeInstanceOf(NotFoundException);
      expect(await h.prisma.swipeReport.count({ where: { reporterId: a.id } })).toBe(0);
      expect(await h.row(a.id, b.id)).toBeNull();
    });

    it('the reporter is deleted during their own report: a 404, never a 409 or a 500', async () => {
      const { a, photoB } = await couple();
      const deletion = await deleting(a.id);
      const report = h.swipe.report(a.id, { photoId: photoB.id, reason: 'SPAM' }).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await report).toBeInstanceOf(NotFoundException);
    });

    it('the voter is deleted during their own vote: a 404 and nothing left behind', async () => {
      const { a, b, photoB } = await couple();
      const deletion = await deleting(a.id);
      const vote = h.swipe.vote(a.id, photoB.id, true, true).then(
        () => 'taken',
        (error: unknown) => error,
      );
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await vote).toBeInstanceOf(NotFoundException);
      expect(
        await h.prisma.swipePersonVote.count({
          where: { OR: [{ voterId: a.id }, { ownerId: a.id }] },
        }),
      ).toBe(0);
      expect(b.id).toBeDefined();
    });

    it('the match made at the instant the other account is deleted does not exist (createMatch)', async () => {
      const { a, b } = await couple();
      const deletion = await deleting(b.id);
      const made = h.repository.createMatch(a.id, b.id);
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await made).toBeNull();
      expect(
        await h.prisma.swipeMatch.count({ where: { OR: [{ userAId: a.id }, { userBId: a.id }] } }),
      ).toBe(0);
    });

    it('a deletion waits for a vote in flight and then takes its rows with it', async () => {
      const { a, b, photoB } = await couple();
      await h.swipe.vote(a.id, photoB.id, true);
      // A vote in flight holds the pair and both accounts (FOR KEY SHARE).
      const inFlight = await h.hold(a.id, b.id, async (tx) => {
        expect(await lockAccounts(tx, a.id, b.id)).toBe(true);
      });
      // A Prisma query only starts when something waits for it.
      const deletion = h.prisma.user.delete({ where: { id: b.id } }).then((user) => user);
      await h.waiting(1);
      inFlight.release();
      await inFlight.finished;
      await deletion;
      expect(
        await h.prisma.swipePersonVote.count({
          where: { OR: [{ voterId: b.id }, { ownerId: b.id }] },
        }),
      ).toBe(0);
    });
  });
});
