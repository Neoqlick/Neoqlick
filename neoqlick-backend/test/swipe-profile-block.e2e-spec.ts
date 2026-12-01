import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, type Harness, type Person } from './votes-harness.js';

function answer(res: request.Response) {
  const { requestId: _requestId, ...body } = res.body as Record<string, unknown>;
  const headers = Object.fromEntries(
    Object.entries(res.headers).filter(
      ([name]) => !/^(date|etag|x-request-id)$|^x-ratelimit/i.test(name),
    ),
  );
  return { status: res.status, body, headers };
}

/**
 * Blocking from a person's page or card (architecture 6.2): `POST /swipe/people/block` with the
 * photo on screen or the match, never an account id. It is the block of the three apps, so these
 * tests look at the three tables, at the match, and at the order against a vote in flight.
 */
describe('Swipe: block a person from their page (e2e)', () => {
  let h: Harness;
  const forget = () =>
    h.prisma.user.deleteMany({ where: { email: { startsWith: 'e2e-votes-swb' } } });

  beforeAll(async () => {
    h = await boot();
    await forget();
  });

  afterAll(async () => {
    await forget();
    await h.close();
  });

  const member = (label: string, extra: Parameters<Harness['member']>[1] = {}) =>
    h.member(`swb${label}`, extra);

  async function shown(label: string) {
    const person = await member(label);
    return { person, photo: await h.photo(person.id) };
  }

  const block = (who: Person, body: Record<string, unknown>) =>
    request(h.server()).post('/v1/swipe/people/block').set(who.auth).send(body);

  const matchOf = (a: Person, b: Person) => {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    return h.prisma.swipeMatch.create({ data: { userAId, userBId } });
  };

  /** The block of `a` on `b` in each of the three apps. */
  async function blocks(a: Person, b: Person) {
    const where = { blockerId_blockedId: { blockerId: a.id, blockedId: b.id } };
    return [
      await h.prisma.swipeBlock.findUnique({ where }),
      await h.prisma.cruisingBlock.findUnique({ where }),
      await h.prisma.videochatBlock.findUnique({ where }),
    ].map((row) => row !== null);
  }

  const anyBlock = (a: Person, b: Person) =>
    h.prisma.swipeBlock.count({
      where: {
        OR: [
          { blockerId: a.id, blockedId: b.id },
          { blockerId: b.id, blockedId: a.id },
        ],
      },
    });

  /** Starts the calls one after the other, each already waiting for the pair's lock. */
  async function inOrder(a: Person, b: Person, calls: Array<() => Promise<unknown>>) {
    const lock = await h.hold(a.id, b.id);
    const running: Array<Promise<unknown>> = [];
    for (const [index, call] of calls.entries()) {
      running.push(
        call().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ),
      );
      await h.waiting(index + 1);
    }
    lock.release();
    await lock.finished;
    return Promise.all(running) as Promise<Array<{ value?: unknown; error?: unknown }>>;
  }

  describe('what it does', () => {
    it('by the photo on screen: the block of the three apps, one way, and a match ends', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const match = await matchOf(me, person);
      await h.prisma.swipeMessage.create({
        data: { matchId: match.id, senderId: person.id, text: 'hola' },
      });
      expect((await block(me, { photoId: photo.id })).status).toBe(204);
      expect(await blocks(me, person)).toEqual([true, true, true]);
      expect(await blocks(person, me)).toEqual([false, false, false]);
      expect(await h.matchBetween(me, person)).toBeNull();
      expect(await h.prisma.swipeMessage.count({ where: { matchId: match.id } })).toBe(0);
      // Neither sees the other again: the page is a 404 both ways.
      await request(h.server()).get(`/v1/swipe/people/${person.nickname}`).set(me.auth).expect(404);
      await request(h.server()).get(`/v1/swipe/people/${me.nickname}`).set(person.auth).expect(404);
      expect(await h.inDeck(me, person)).toBe(false);
    });

    it('by the match, too (a match with no public photo as well)', async () => {
      const me = await member('me');
      const person = await member('bare');
      const match = await matchOf(me, person);
      expect((await block(me, { matchId: match.id })).status).toBe(204);
      expect(await blocks(me, person)).toEqual([true, true, true]);
      expect(await h.matchBetween(me, person)).toBeNull();
    });

    it('again by the photo: 204 and nothing more; the match ended, so by the match it is a 404', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const match = await matchOf(me, person);
      expect((await block(me, { photoId: photo.id })).status).toBe(204);
      expect((await block(me, { photoId: photo.id })).status).toBe(204);
      expect(
        await h.prisma.swipeBlock.count({ where: { blockerId: me.id, blockedId: person.id } }),
      ).toBe(1);
      expect((await block(me, { matchId: match.id })).status).toBe(404);
    });

    it('twice at once, by the photo and by the match: both are 204 and there is one block', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const match = await matchOf(me, person);
      const lock = await h.hold(me.id, person.id);
      const answers = [
        block(me, { photoId: photo.id }).then((res) => res.status),
        block(me, { matchId: match.id }).then((res) => res.status),
        block(me, { matchId: match.id }).then((res) => res.status),
      ];
      await h.waiting(3);
      lock.release();
      await lock.finished;
      expect(await Promise.all(answers)).toEqual([204, 204, 204]);
      expect(
        await h.prisma.swipeBlock.count({ where: { blockerId: me.id, blockedId: person.id } }),
      ).toBe(1);
      expect(await h.matchBetween(me, person)).toBeNull();
    });

    it('a person who blocked me and whom I then block by their photo: not visible, 404', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      await h.prisma.swipeBlock.create({ data: { blockerId: person.id, blockedId: me.id } });
      expect((await block(me, { photoId: photo.id })).status).toBe(404);
      expect(await anyBlock(me, person)).toBe(1);
    });

    it('asks only that I entered Swipe and am not suspended: old rules still block', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      await h.prisma.swipeProfile.update({
        where: { userId: me.id },
        data: { termsVersion: 'old' },
      });
      expect((await block(me, { photoId: photo.id })).status).toBe(204);
      expect(await blocks(me, person)).toEqual([true, true, true]);
      const banned = await member('ban');
      await h.prisma.swipeProfile.update({
        where: { userId: banned.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      expect((await block(banned, { photoId: (await shown('b')).photo.id })).status).toBe(403);
      const stranger = await h.prisma.user.create({
        data: {
          email: `e2e-votes-swbs-${randomUUID().slice(0, 6)}@neoqlick.test`,
          name: 'x',
          passwordHash: 'x',
          username: `swbs_${randomUUID().slice(0, 6)}`,
        },
      });
      const { JwtService } = await import('@nestjs/jwt');
      const token = await h.app
        .get(JwtService)
        .signAsync({ sub: stranger.id, email: stranger.email, name: 'x', role: 'CLIENT' });
      await request(h.server())
        .post('/v1/swipe/people/block')
        .set({ Authorization: `Bearer ${token}` })
        .send({ photoId: photo.id })
        .expect(409);
      await request(h.server())
        .post('/v1/swipe/people/block')
        .send({ photoId: photo.id })
        .expect(401);
    });
  });

  describe('a report', () => {
    it('somebody I reported can be blocked (it tells nothing); whoever reported me is a 404', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const report = { like: false, synthetic: true, reportedAt: new Date() };
      await h.prisma.swipePersonVote.create({
        data: { voterId: me.id, ownerId: person.id, ...report },
      });
      expect((await block(me, { photoId: photo.id })).status).toBe(204);
      expect(await blocks(me, person)).toEqual([true, true, true]);
      const other = await shown('b');
      await h.prisma.swipePersonVote.create({
        data: { voterId: other.person.id, ownerId: me.id, ...report },
      });
      expect((await block(me, { photoId: other.photo.id })).status).toBe(404);
      expect(await anyBlock(me, other.person)).toBe(0);
    });
  });

  describe('the body', () => {
    it('one of photoId and matchId, and never an account id', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      expect((await block(me, {})).status).toBe(400);
      expect((await block(me, { photoId: photo.id, matchId: randomUUID() })).status).toBe(400);
      expect((await block(me, { userId: person.id })).status).toBe(400);
      expect((await block(me, { photoId: photo.id, userId: person.id })).status).toBe(400);
      expect((await block(me, { photoId: 'not-a-uuid' })).status).toBe(400);
      expect(await anyBlock(me, person)).toBe(0);
    });
  });

  describe('what I cannot see is one 404', () => {
    it("an unknown photo or match, my own photo, an album or hidden photo, a person I cannot see, another pair's match", async () => {
      const me = await member('me');
      const mine = await h.photo(me.id);
      const album = await member('alb');
      const albumPhoto = await h.photo(album.id, { inAlbum: true });
      const hidden = await member('hid');
      const hiddenPhoto = await h.photo(hidden.id, { status: 'HIDDEN' });
      const gone = await member('gone');
      const gonePhoto = await h.photo(gone.id);
      await h.prisma.swipePhoto.update({
        where: { id: gonePhoto.id },
        data: { deletedAt: new Date() },
      });
      const suspended = await shown('sus');
      await h.prisma.swipeProfile.update({
        where: { userId: suspended.person.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      const inactive = await shown('ina');
      await h.prisma.user.update({ where: { id: inactive.person.id }, data: { isActive: false } });
      const shared = await shown('shs');
      await h.prisma.adultSuspension.create({
        data: {
          userId: shared.person.id,
          category: 'MINOR',
          sourceApp: 'CRUISING',
          reason: 'test',
        },
      });
      const blockedMe = await shown('bkt');
      await h.prisma.swipeBlock.create({
        data: { blockerId: blockedMe.person.id, blockedId: me.id },
      });
      const theyReported = await shown('trp');
      await h.prisma.swipePersonVote.create({
        data: {
          voterId: theyReported.person.id,
          ownerId: me.id,
          like: false,
          synthetic: true,
          reportedAt: new Date(),
        },
      });
      // A person I can see, and the photos of theirs that are not live and public.
      const rich = await shown('rich');
      const richAlbum = await h.photo(rich.person.id, { inAlbum: true });
      const richHidden = await h.photo(rich.person.id, { status: 'HIDDEN' });
      const richGone = await h.photo(rich.person.id);
      await h.prisma.swipePhoto.update({
        where: { id: richGone.id },
        data: { deletedAt: new Date() },
      });
      const x = await member('x');
      const y = await member('y');
      const other = await matchOf(x, y);
      const bodies = [
        { photoId: randomUUID() },
        { photoId: mine.id },
        { photoId: albumPhoto.id },
        { photoId: hiddenPhoto.id },
        { photoId: gonePhoto.id },
        { photoId: suspended.photo.id },
        { photoId: inactive.photo.id },
        { photoId: shared.photo.id },
        { photoId: blockedMe.photo.id },
        { photoId: theyReported.photo.id },
        { photoId: richAlbum.id },
        { photoId: richHidden.id },
        { photoId: richGone.id },
        { matchId: randomUUID() },
        { matchId: other.id },
      ];
      const answers = [];
      for (const body of bodies) answers.push(answer(await block(me, body)));
      expect(answers[0]!.status).toBe(404);
      for (const next of answers) expect(next).toEqual(answers[0]);
      expect(await h.prisma.swipeBlock.count({ where: { blockerId: me.id } })).toBe(0);
      expect(await h.matchBetween(x, y)).not.toBeNull();
      // They cost no name lookup either: the day's misses are not touched.
      expect(
        (await h.prisma.swipeProfile.findUniqueOrThrow({ where: { userId: me.id } })).profileMisses,
      ).toBeNull();
    });
  });

  describe('the limits', () => {
    it('30 a minute per member, as the page', async () => {
      const me = await member('me');
      const { photo } = await shown('a');
      const statuses = await Promise.all(
        Array.from({ length: 36 }, () =>
          block(me, { photoId: photo.id }).then((res) => res.status),
        ),
      );
      expect(statuses.filter((status) => status === 204)).toHaveLength(30);
      expect(statuses.filter((status) => status === 429)).toHaveLength(6);
    });
  });

  describe('against a vote or a match in flight (real transactions, a barrier on the lock)', () => {
    it('the block first: the vote that would match is a 404, and nothing is made', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const mine = await h.photo(me.id);
      await h.prisma.swipePersonVote.create({
        data: { voterId: person.id, ownerId: me.id, like: true },
      });
      const [blocked, voted] = await inOrder(me, person, [
        () => h.swipe.blockPerson(me.id, { photoId: photo.id }),
        () => h.swipe.vote(person.id, mine.id, true),
      ]);
      expect(blocked!.error).toBeUndefined();
      expect(voted!.error).toBeInstanceOf(NotFoundException);
      expect(await h.matchBetween(me, person)).toBeNull();
      expect(await blocks(me, person)).toEqual([true, true, true]);
    });

    it('the vote first: the match is made and the block ends it', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const mine = await h.photo(me.id);
      await h.prisma.swipePersonVote.create({
        data: { voterId: person.id, ownerId: me.id, like: true },
      });
      const [voted, blocked] = await inOrder(me, person, [
        () => h.swipe.vote(me.id, photo.id, true),
        () => h.swipe.blockPerson(me.id, { photoId: photo.id }),
      ]);
      expect(blocked!.error).toBeUndefined();
      expect((voted!.value as { match: unknown }).match).not.toBeNull();
      expect(await h.matchBetween(me, person)).toBeNull();
      expect(await blocks(me, person)).toEqual([true, true, true]);
      // The match was made and ended: it is never made again by a vote.
      await h.swipe.vote(person.id, mine.id, true).catch(() => undefined);
      expect(await h.matchBetween(me, person)).toBeNull();
    });

    it('both block each other at once, one by photo and one by match: both blocks stand', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const match = await matchOf(me, person);
      const results = await inOrder(me, person, [
        () => h.swipe.blockPerson(me.id, { photoId: photo.id }),
        () => h.swipe.blockPerson(person.id, { matchId: match.id }),
      ]);
      expect(results.map((result) => result.error)).toEqual([undefined, undefined]);
      expect(await blocks(me, person)).toEqual([true, true, true]);
      expect(await blocks(person, me)).toEqual([true, true, true]);
    });

    it('what was seen before the person blocked me is still blocked: both blocks stand', async () => {
      const me = await member('me');
      const { person, photo } = await shown('a');
      const [theirs, mine] = await inOrder(me, person, [
        () => h.safety.block(person.id, me.id, 'SWIPE'),
        () => h.swipe.blockPerson(me.id, { photoId: photo.id }),
      ]);
      expect(theirs!.error).toBeUndefined();
      // The visibility is read before the lock: it passed, and my block is simply written.
      expect(mine!.error).toBeUndefined();
      expect(await blocks(me, person)).toEqual([true, true, true]);
    });
  });
});
