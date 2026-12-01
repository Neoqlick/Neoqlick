import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { AccountRepository } from '../src/modules/auth/account.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { boot, type Harness, type Person } from './votes-harness.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/**
 * People are liked, not photos (architecture 6.2). One test (or more) per row of the design's table
 * of cases; the races are in swipe-person-votes-race.e2e-spec.ts and the migration in
 * swipe-person-votes-migration.e2e-spec.ts.
 */
describe('Swipe person votes (e2e)', () => {
  let h: Harness;
  let admin: Person;

  beforeAll(async () => {
    h = await boot();
    admin = await h.member('Admin', { role: 'ADMIN' });
  });

  afterAll(async () => {
    await h.close();
  });

  /** A viewer and a country: whoever a test makes in it is the only people the viewer can see. */
  async function scene() {
    const country = await h.newCountry();
    const viewer = await h.member('Vi', { country, onlyCountry: true });
    const owner = (label: string) => h.member(label, { country });
    return { country, viewer, owner };
  }

  /** Spies the "tell the person" step (mail and push), which runs after the commit. */
  function noticesTo(userId: string, kind: string) {
    const spy = vi.spyOn(
      h.swipe as unknown as { notifyUser: (...args: unknown[]) => unknown },
      'notifyUser',
    );
    return () => spy.mock.calls.filter((call) => call[0] === userId && call[1] === kind).length;
  }

  describe('row 1: no vote, 1 to 10 live photos: the deck has one card', () => {
    it('a person with three photos is one card with all of them, newest first', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const old = await h.photo(bea.id, { age: 3 * DAY });
      const mid = await h.photo(bea.id, { age: 2 * DAY });
      const newest = await h.photo(bea.id, { age: 1 * DAY });
      const solo = await owner('Sol');
      const only = await h.photo(solo.id);
      const cards = await h.deck(viewer);
      expect(cards.filter((card) => card.nickname === bea.nickname)).toHaveLength(1);
      const card = cards.find((candidate) => candidate.nickname === bea.nickname)!;
      expect(card.photos.map((photo) => photo.id)).toEqual([newest.id, mid.id, old.id]);
      // The first photo's, as before; never the person's id.
      expect(card).toMatchObject({ id: newest.id, ref: newest.ref, width: 10, height: 10 });
      expect(JSON.stringify(cards)).not.toContain(bea.id);
      expect(cards.find((candidate) => candidate.nickname === solo.nickname)!.photos).toEqual([
        { id: only.id, ref: only.ref, width: 10, height: 10 },
      ]);
    });

    it('shows at most ten photos of a person', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      for (let i = 0; i < 12; i += 1) await h.photo(bea.id, { age: i * MINUTE });
      const card = (await h.deck(viewer)).find((candidate) => candidate.nickname === bea.nickname)!;
      expect(card.photos).toHaveLength(10);
    });

    it('leaves out pending, hidden and album photos of the card', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const live = await h.photo(bea.id);
      await h.photo(bea.id, { status: 'PENDING' });
      await h.photo(bea.id, { status: 'HIDDEN' });
      await h.photo(bea.id, { inAlbum: true });
      const card = (await h.deck(viewer)).find((candidate) => candidate.nickname === bea.nickname)!;
      expect(card.photos.map((photo) => photo.id)).toEqual([live.id]);
    });
  });

  describe('row 2: not in the deck, and a vote is a 404, when the person cannot be seen', () => {
    const reasons: Array<{
      name: string;
      setup: (owner: Person, viewer: Person, h: Harness) => Promise<string>;
    }> = [
      {
        name: 'only a pending photo',
        setup: async (owner) => (await h.photo(owner.id, { status: 'PENDING' })).id,
      },
      {
        name: 'only a hidden photo',
        setup: async (owner) => (await h.photo(owner.id, { status: 'HIDDEN' })).id,
      },
      {
        name: 'only an album photo',
        setup: async (owner) => (await h.photo(owner.id, { inAlbum: true })).id,
      },
      {
        name: 'an inactive account',
        setup: async (owner) => {
          await h.prisma.user.update({ where: { id: owner.id }, data: { isActive: false } });
          return (await h.photo(owner.id)).id;
        },
      },
      {
        name: 'suspended',
        setup: async (owner) => {
          await h.prisma.swipeProfile.update({
            where: { userId: owner.id },
            data: { suspendedAt: new Date(), suspendedUntil: null },
          });
          return (await h.photo(owner.id)).id;
        },
      },
      {
        name: 'blocked by the viewer',
        setup: async (owner, viewer) => {
          await h.prisma.swipeBlock.create({ data: { blockerId: viewer.id, blockedId: owner.id } });
          return (await h.photo(owner.id)).id;
        },
      },
      {
        name: 'blocking the viewer',
        setup: async (owner, viewer) => {
          await h.prisma.swipeBlock.create({ data: { blockerId: owner.id, blockedId: viewer.id } });
          return (await h.photo(owner.id)).id;
        },
      },
    ];

    it('control: with none of these the person is in the deck and the vote is taken', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      expect(await h.inDeck(viewer, bea)).toBe(true);
      await h.vote(viewer, photo.id, true).expect(200);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
    });

    for (const reason of reasons) {
      it(`${reason.name}: not in the deck, 404, nothing written`, async () => {
        const { viewer, owner } = await scene();
        const bea = await owner('Bea');
        const photoId = await reason.setup(bea, viewer, h);
        expect(await h.inDeck(viewer, bea)).toBe(false);
        await h.vote(viewer, photoId, true).expect(404);
        await h.vote(viewer, photoId, false).expect(404);
        expect(await h.row(viewer.id, bea.id)).toBeNull();
      });
    }

    it('an owner on old terms with a live photo IS in the deck and can be voted', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.prisma.swipeProfile.update({
        where: { userId: bea.id },
        data: { termsVersion: 'old-terms' },
      });
      expect(await h.inDeck(viewer, bea)).toBe(true);
      await h.vote(viewer, photo.id, true).expect(200);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
    });

    it('a suspension that ended no longer hides the person', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      await h.photo(bea.id);
      await h.prisma.swipeProfile.update({
        where: { userId: bea.id },
        data: {
          suspendedAt: new Date(Date.now() - 2 * DAY),
          suspendedUntil: new Date(Date.now() - DAY),
        },
      });
      expect(await h.inDeck(viewer, bea)).toBe(true);
    });

    it('a living match: not in the deck, 404, and the rows and the match stay as they were', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const [userAId, userBId] = viewer.id < bea.id ? [viewer.id, bea.id] : [bea.id, viewer.id];
      const match = await h.prisma.swipeMatch.create({ data: { userAId, userBId } });
      expect(await h.inDeck(viewer, bea)).toBe(false);
      await h.vote(viewer, photo.id, true).expect(404);
      await h.vote(viewer, photo.id, true, true).expect(404);
      expect(await h.row(viewer.id, bea.id)).toBeNull();
      expect(await h.prisma.swipeMatch.findUnique({ where: { id: match.id } })).not.toBeNull();
    });

    it('a living match hides the person whichever id is the smaller one', async () => {
      const country = await h.newCountry();
      const viewer = await h.member('Vi', { country, onlyCountry: true });
      // The ids are chosen: one below every other id, one above (the pair is ordered by id).
      const below = await h.member('Low', { country, id: `00000000-${randomUUID().slice(9)}` });
      const above = await h.member('High', { country, id: `ffffffff-${randomUUID().slice(9)}` });
      for (const person of [below, above]) {
        await h.photo(person.id);
        expect(await h.inDeck(viewer, person)).toBe(true);
        const [userAId, userBId] =
          viewer.id < person.id ? [viewer.id, person.id] : [person.id, viewer.id];
        await h.prisma.swipeMatch.create({ data: { userAId, userBId } });
        expect(await h.inDeck(viewer, person)).toBe(false);
      }
      expect(below.id < viewer.id && viewer.id < above.id).toBe(true);
    });

    it('the voter must be allowed too: a suspended voter is a 403, old terms a 409, nothing written', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      await h.vote(viewer, photo.id, true).expect(403);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { suspendedAt: null, termsVersion: 'old-terms' },
      });
      await h.vote(viewer, photo.id, true).expect(409);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { termsVersion: SWIPE_TERMS_VERSION },
      });
      expect(await h.row(viewer.id, bea.id)).toBeNull();
    });

    it('a photo of oneself or one that does not exist is a 404', async () => {
      const { viewer } = await scene();
      const mine = await h.photo(viewer.id);
      expect((await h.vote(viewer, mine.id, true)).status).toBe(404);
      expect((await h.vote(viewer, '00000000-0000-4000-8000-000000000000', true)).status).toBe(404);
    });
  });

  describe('row 3: a like that is not liked back', () => {
    it('is one row, and no photo they add or delete brings the person back', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const first = await h.photo(bea.id, { age: 2 * DAY });
      const second = await h.photo(bea.id, { age: DAY });
      const res = await h.vote(viewer, first.id, true).expect(200);
      expect(res.body).toEqual({ match: null, recorded: true });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({
        like: true,
        superLike: false,
        returnsAt: null,
        reportedAt: null,
        matchedAt: null,
        synthetic: false,
      });
      expect(await h.inDeck(viewer, bea)).toBe(false);
      await h.photo(bea.id);
      expect(await h.inDeck(viewer, bea)).toBe(false);
      // A like on the person's other photo is the same vote.
      const again = await h.vote(viewer, second.id, true).expect(200);
      expect(again.body).toEqual({ match: null, recorded: false });
      // Deleting every photo they had keeps the vote.
      await h.prisma.swipePhoto.deleteMany({ where: { ownerId: bea.id } });
      await h.photo(bea.id);
      expect(await h.inDeck(viewer, bea)).toBe(false);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      expect(await h.prisma.swipePersonVote.count({ where: { voterId: viewer.id } })).toBe(1);
    });

    it('one like per person however many photos: the person is one row', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photos = [await h.photo(bea.id), await h.photo(bea.id), await h.photo(bea.id)];
      const answers = [];
      for (const photo of photos)
        answers.push((await h.vote(viewer, photo.id, true).expect(200)).body);
      expect(answers.map((answer) => answer.recorded)).toEqual([true, false, false]);
      expect(await h.prisma.swipePersonVote.count({ where: { voterId: viewer.id } })).toBe(1);
    });
  });

  describe('row 4: a like that is liked back makes one match', () => {
    it('is returned with the vote and told to the other person once', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photoA = await h.photo(viewer.id);
      const photoB = await h.photo(bea.id);
      const told = noticesTo(bea.id, 'match');
      await h.vote(bea, photoA.id, true).expect(200);
      const res = await h.vote(viewer, photoB.id, true).expect(200);
      expect(res.body).toMatchObject({ match: { nickname: bea.nickname }, recorded: true });
      expect(
        await h.prisma.swipeMatch.count({
          where: { OR: [{ userAId: viewer.id }, { userBId: viewer.id }] },
        }),
      ).toBe(1);
      expect(told()).toBe(1);
      // Both rows say they matched; the one made for it is not a vote.
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true, synthetic: false });
      expect((await h.row(viewer.id, bea.id))?.matchedAt).not.toBeNull();
      expect((await h.row(bea.id, viewer.id))?.matchedAt).not.toBeNull();
      // The second tab, the old page, a double press, from either side: a living match changes nothing.
      await h.vote(viewer, photoB.id, true).expect(404);
      await h.vote(bea, photoA.id, true).expect(404);
      expect(told()).toBe(1);
      expect(
        await h.prisma.swipeMatch.count({
          where: { OR: [{ userAId: viewer.id }, { userBId: viewer.id }] },
        }),
      ).toBe(1);
    });

    it('also when both like at the same instant: one match, and the rows agree', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photoA = await h.photo(viewer.id);
      const photoB = await h.photo(bea.id);
      const [one, two] = await Promise.all([
        h.vote(viewer, photoB.id, true),
        h.vote(bea, photoA.id, true),
      ]);
      expect([one.status, two.status]).toEqual([200, 200]);
      expect([one.body.match, two.body.match].filter((match) => match !== null)).toHaveLength(1);
      expect(
        await h.prisma.swipeMatch.count({
          where: { OR: [{ userAId: viewer.id }, { userBId: viewer.id }] },
        }),
      ).toBe(1);
    });

    it('a pass does not make a match, a like after the other passed does not either', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photoA = await h.photo(viewer.id);
      const photoB = await h.photo(bea.id);
      await h.vote(bea, photoA.id, false).expect(200);
      const res = await h.vote(viewer, photoB.id, true).expect(200);
      expect(res.body.match).toBeNull();
      expect(await h.matchBetween(viewer, bea)).toBeNull();
    });
  });

  describe('rows 5 and 6: a pass comes back after 30 days, and then the new vote replaces it', () => {
    it('stays away for 30 days whatever photos they add, then comes up and can be voted', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const t0 = new Date();
      await h.swipe.vote(viewer.id, photo.id, false, false, t0);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({
        like: false,
        returnsAt: new Date(t0.getTime() + 30 * DAY),
        createdAt: t0,
        synthetic: false,
      });
      // Another photo of theirs does not bring them back.
      await h.photo(bea.id);
      const names = async (now: Date) =>
        (await h.swipe.deck(viewer.id, now)).map((card) => card.nickname);
      expect(await names(new Date(t0.getTime() + 29 * DAY))).not.toContain(bea.nickname);
      // Voting again meanwhile changes nothing.
      const early = await h.swipe.vote(
        viewer.id,
        photo.id,
        true,
        false,
        new Date(t0.getTime() + 10 * DAY),
      );
      expect(early).toEqual({ match: null, recorded: false });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: false });
      // On the day it comes back, and later.
      expect(await names(new Date(t0.getTime() + 30 * DAY))).toContain(bea.nickname);
      const later = new Date(t0.getTime() + 31 * DAY);
      expect(await names(later)).toContain(bea.nickname);
      const liked = await h.swipe.vote(viewer.id, photo.id, true, false, later);
      expect(liked).toEqual({ match: null, recorded: true });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({
        like: true,
        returnsAt: null,
        createdAt: later,
      });
      expect(await h.prisma.swipePersonVote.count({ where: { voterId: viewer.id } })).toBe(1);
      expect(await names(later)).not.toContain(bea.nickname);
    });

    it('a pass that came back and is liked by the other makes the match', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photoB = await h.photo(bea.id);
      const photoA = await h.photo(viewer.id);
      const t0 = new Date();
      await h.swipe.vote(viewer.id, photoB.id, false, false, t0);
      await h.swipe.vote(bea.id, photoA.id, true, false, t0);
      const later = new Date(t0.getTime() + 31 * DAY);
      const res = await h.swipe.vote(viewer.id, photoB.id, true, false, later);
      expect(res.match).not.toBeNull();
      expect(res.recorded).toBe(true);
    });

    it('a pass again after it came back sets a new 30 days', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const t0 = new Date();
      await h.swipe.vote(viewer.id, photo.id, false, false, t0);
      const later = new Date(t0.getTime() + 31 * DAY);
      await h.swipe.vote(viewer.id, photo.id, false, false, later);
      expect((await h.row(viewer.id, bea.id))?.returnsAt).toEqual(
        new Date(later.getTime() + 30 * DAY),
      );
    });
  });

  describe('row 7: a vote that already counts changes nothing', () => {
    it('a like again, with a love or on another photo: recorded false, no love spent', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const one = await h.photo(bea.id);
      const two = await h.photo(bea.id);
      await h.vote(viewer, one.id, true).expect(200);
      const before = await h.row(viewer.id, bea.id);
      const again = await h.vote(viewer, two.id, true, true).expect(200);
      expect(again.body).toEqual({ match: null, recorded: false });
      expect(await h.row(viewer.id, bea.id)).toEqual(before);
      const me = await request(h.server()).get('/v1/swipe/me').set(viewer.auth).expect(200);
      expect(me.body.superLikesLeft).toBe(3);
    });

    it('a like on a pass that has not come back: the pass stays', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.vote(viewer, photo.id, false).expect(200);
      const before = await h.row(viewer.id, bea.id);
      const res = await h.vote(viewer, photo.id, true).expect(200);
      expect(res.body.recorded).toBe(false);
      expect(await h.row(viewer.id, bea.id)).toEqual(before);
    });

    it('a repeat with no loves left is recorded false, never a 429; a new person is the 429', async () => {
      const { viewer, owner } = await scene();
      const people = [];
      for (const label of ['Ana', 'Bea', 'Cai', 'Dan']) {
        const person = await owner(label);
        people.push({ person, photo: await h.photo(person.id) });
      }
      for (const { photo } of people.slice(0, 3))
        await h.vote(viewer, photo.id, true, true).expect(200);
      const repeat = await h.vote(viewer, people[0]!.photo.id, true, true).expect(200);
      expect(repeat.body.recorded).toBe(false);
      await h.vote(viewer, people[3]!.photo.id, true, true).expect(429);
      expect(await h.row(viewer.id, people[3]!.person.id)).toBeNull();
    });
  });

  describe('row 8: a love, 3 a day over people', () => {
    it('is counted over people (another photo of the same person spends nothing), tells the owner once, comes first', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const one = await h.photo(bea.id);
      const two = await h.photo(bea.id);
      const told = noticesTo(bea.id, 'loved');
      const res = await h.vote(viewer, one.id, true, true).expect(200);
      expect(res.body).toEqual({ match: null, recorded: true });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true, superLike: true });
      await h.vote(viewer, two.id, true, true).expect(200);
      expect(told()).toBe(1);
      const me = await request(h.server()).get('/v1/swipe/me').set(viewer.auth).expect(200);
      expect(me.body.superLikesLeft).toBe(2);
    });

    it('the loved person sees whoever loved them first, with lovesYou', async () => {
      const country = await h.newCountry();
      const bea = await h.member('Bea', { country, onlyCountry: true });
      const fans = [];
      for (const label of ['Fan1', 'Fan2']) fans.push(await h.member(label, { country }));
      const other = await h.member('Other', { country });
      await h.photo(other.id);
      const fanPhotos = [await h.photo(fans[0]!.id), await h.photo(fans[1]!.id)];
      const beaPhoto = await h.photo(bea.id, { age: DAY });
      // The second fan's photos are older than the other person's, yet they come first.
      await h.prisma.swipePhoto.update({
        where: { id: fanPhotos[1]!.id },
        data: { createdAt: new Date(Date.now() - 5 * DAY) },
      });
      await h.vote(fans[1]!, beaPhoto.id, true, true).expect(200);
      const deck = await h.deck(bea);
      expect(deck[0]).toMatchObject({ nickname: fans[1]!.nickname, lovesYou: true });
      expect(deck.find((card) => card.nickname === other.nickname)).toMatchObject({
        lovesYou: false,
      });
    });

    it('allows 3 a day, the fourth is a 429 with nothing written, the next day it is allowed', async () => {
      const { viewer, owner } = await scene();
      const photos = [];
      for (const label of ['Ana', 'Bea', 'Cai', 'Dan']) {
        const person = await owner(label);
        photos.push({ person, photo: await h.photo(person.id) });
      }
      const t0 = new Date();
      for (const { photo } of photos.slice(0, 3)) {
        await h.swipe.vote(viewer.id, photo.id, true, true, t0);
      }
      await expect(
        h.swipe.vote(viewer.id, photos[3]!.photo.id, true, true, t0),
      ).rejects.toMatchObject({ status: 429 });
      expect(await h.row(viewer.id, photos[3]!.person.id)).toBeNull();
      // A plain like is still allowed.
      await h.swipe.vote(viewer.id, photos[3]!.photo.id, true, false, t0);
      // Not the next minute, but 25 hours later (the window is 24 hours).
      const next = await owner('Eli');
      const nextPhoto = await h.photo(next.id);
      const tomorrow = new Date(t0.getTime() + 25 * 60 * MINUTE);
      await h.swipe.vote(viewer.id, nextPhoto.id, true, true, tomorrow);
      expect(await h.row(viewer.id, next.id)).toMatchObject({ superLike: true });
    });
  });

  describe('row 9: undo within 10 minutes', () => {
    it('removes the row, brings the card back with its photos and gives the love back', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const one = await h.photo(bea.id, { age: DAY });
      const two = await h.photo(bea.id);
      await h.vote(viewer, one.id, true, true).expect(200);
      expect(await h.inDeck(viewer, bea)).toBe(false);
      const undone = await request(h.server())
        .post('/v1/swipe/votes/undo')
        .set(viewer.auth)
        .expect(200);
      expect(undone.body.card).toMatchObject({
        id: two.id,
        nickname: bea.nickname,
        lovesYou: false,
      });
      expect(undone.body.card.photos.map((photo: { id: string }) => photo.id)).toEqual([
        two.id,
        one.id,
      ]);
      expect(await h.row(viewer.id, bea.id)).toBeNull();
      expect(await h.inDeck(viewer, bea)).toBe(true);
      const me = await request(h.server()).get('/v1/swipe/me').set(viewer.auth).expect(200);
      expect(me.body.superLikesLeft).toBe(3);
      // Nothing left to undo.
      await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(404);
    });

    it('the card says if they loved me, and a pass can be taken back too', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(bea, mine.id, true, true).expect(200);
      await h.vote(viewer, photo.id, false).expect(200);
      const undone = await request(h.server())
        .post('/v1/swipe/votes/undo')
        .set(viewer.auth)
        .expect(200);
      expect(undone.body.card).toMatchObject({ nickname: bea.nickname, lovesYou: true });
      expect(await h.row(viewer.id, bea.id)).toBeNull();
    });

    it('is a 404 after 10 minutes and the vote stays', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const t0 = new Date();
      await h.swipe.vote(viewer.id, photo.id, true, false, t0);
      await expect(
        h.swipe.undoVote(viewer.id, new Date(t0.getTime() + 11 * MINUTE)),
      ).rejects.toMatchObject({ status: 404 });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      // Just inside the window it works.
      await expect(
        h.swipe.undoVote(viewer.id, new Date(t0.getTime() + 9 * MINUTE)),
      ).resolves.toBeDefined();
    });

    it('is refused inside its transaction past the window too (a request that was slow)', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const t0 = new Date();
      await h.swipe.vote(viewer.id, photo.id, true, false, t0);
      const seen = (await h.repository.lastRealVote(viewer.id))!;
      const late = new Date(t0.getTime() + 11 * MINUTE);
      expect(await h.repository.undoVote(viewer.id, seen, late, 10 * MINUTE)).toEqual({
        kind: 'gone',
      });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
    });

    it('is a 409 when the vote made a match, and the match stays', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(bea, mine.id, true).expect(200);
      await h.vote(viewer, photo.id, true).expect(200);
      await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(409);
      expect(await h.matchBetween(viewer, bea)).not.toBeNull();
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
    });

    it('is a 404 when the person is blocked, suspended or has no live photo, and the vote stays', async () => {
      for (const make of [
        async (bea: Person, viewer: Person) => {
          await h.prisma.swipeBlock.create({ data: { blockerId: bea.id, blockedId: viewer.id } });
        },
        async (bea: Person) => {
          await h.prisma.swipeProfile.update({
            where: { userId: bea.id },
            data: { suspendedAt: new Date(), suspendedUntil: null },
          });
        },
        async (bea: Person) => {
          await h.prisma.swipePhoto.updateMany({
            where: { ownerId: bea.id },
            data: { status: 'HIDDEN' },
          });
        },
        async (bea: Person) => {
          await h.prisma.user.update({ where: { id: bea.id }, data: { isActive: false } });
        },
      ]) {
        const { viewer, owner } = await scene();
        const bea = await owner('Bea');
        const photo = await h.photo(bea.id);
        await h.vote(viewer, photo.id, true).expect(200);
        await make(bea, viewer);
        await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(404);
        expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      }
    });

    it('is a 404 when the last vote was reported, and a report that made its own row is never the one undone', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const cai = await owner('Cai');
      const beaPhoto = await h.photo(bea.id);
      const caiPhoto = await h.photo(cai.id);
      await h.vote(viewer, beaPhoto.id, true).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: beaPhoto.id, reason: 'SPAM' })
        .expect(204);
      await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(404);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      // A report of someone never voted on makes a row that is not a vote: the last vote is Cai's.
      await h.vote(viewer, caiPhoto.id, true).expect(200);
      const dan = await owner('Dan');
      const danPhoto = await h.photo(dan.id);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: danPhoto.id, reason: 'SPAM' })
        .expect(204);
      const undone = await request(h.server())
        .post('/v1/swipe/votes/undo')
        .set(viewer.auth)
        .expect(200);
      expect(undone.body.card.nickname).toBe(cai.nickname);
      expect(await h.row(viewer.id, dan.id)).toMatchObject({ synthetic: true });
    });
  });

  describe('row 11: a report', () => {
    it('never comes up again, is not undone, and nothing else of the row moves', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.vote(viewer, photo.id, true, true).expect(200);
      const before = await h.row(viewer.id, bea.id);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'HARASSMENT' })
        .expect(204);
      const after = await h.row(viewer.id, bea.id);
      expect(after?.reportedAt).not.toBeNull();
      // Like, love and date stay: the numbers, "loves you" and the love limit do not move.
      expect({ ...after, reportedAt: null }).toEqual({ ...before, reportedAt: null });
      const me = await request(h.server()).get('/v1/swipe/me').set(viewer.auth).expect(200);
      expect(me.body.superLikesLeft).toBe(2);
      expect(await h.inDeck(viewer, bea)).toBe(false);
      // Never undone, never voted again.
      await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(404);
      const again = await h.vote(viewer, photo.id, false).expect(200);
      expect(again.body.recorded).toBe(false);
      expect((await h.row(viewer.id, bea.id))?.like).toBe(true);
    });

    it('with no vote it makes a row that counts as a vote but is none: out of the numbers', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const calm = await request(h.server()).get('/v1/swipe/stats').set(bea.auth).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      expect(await h.row(viewer.id, bea.id)).toMatchObject({
        like: false,
        superLike: false,
        returnsAt: null,
        synthetic: true,
      });
      expect(await h.inDeck(viewer, bea)).toBe(false);
      const stats = await request(h.server()).get('/v1/swipe/stats').set(bea.auth).expect(200);
      expect(stats.body).toEqual(calm.body);
      expect(stats.body.week).toEqual({ views: 0, likes: 0, loves: 0, matches: 0 });
      // It exists as a report for the team, as before.
      const reports = await request(h.server())
        .get('/v1/admin/swipe/reports')
        .set(admin.auth)
        .expect(200);
      expect(
        reports.body.items.some(
          (item: { photo: { id: string } | null }) => item.photo?.id === photo.id,
        ),
      ).toBe(true);
    });

    it('the reported person never sees the reporter again, and a vote of theirs makes no match', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(viewer, photo.id, true).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      // Bea likes the viewer through an old card: the same 404 as for a suspended person, and
      // nothing is written.
      const answer = await h.vote(bea, mine.id, true).expect(404);
      expect(await h.row(bea.id, viewer.id)).toBeNull();
      expect(await h.matchBetween(viewer, bea)).toBeNull();
      const gone = await owner('Gone');
      const gonePhoto = await h.photo(gone.id);
      await h.prisma.swipeProfile.update({
        where: { userId: gone.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      const suspended = await h.vote(bea, gonePhoto.id, true).expect(404);
      expect({ ...suspended.body, requestId: '' }).toEqual({ ...answer.body, requestId: '' });
    });

    it('the files of their photos answer 404 too, except to a living match; the reporter keeps theirs', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      // A real file behind both photos: without one every answer would be 404.
      for (const each of [mine, photo]) {
        const storageKey = await h.storage.write(Buffer.from('RIFF0000WEBP'));
        await h.prisma.swipePhoto.update({ where: { id: each.id }, data: { storageKey } });
      }
      const status = async (who: Person, id: string) =>
        (await request(h.server()).get(`/v1/swipe/photos/${id}/file`).set(who.auth)).status;
      expect(await status(bea, mine.id)).toBe(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      expect(await status(bea, mine.id)).toBe(404);
      expect(await status(viewer, photo.id)).toBe(200);
      expect(await status(admin, mine.id)).toBe(200);
      await h.repository.createMatch(viewer.id, bea.id);
      expect(await status(bea, mine.id)).toBe(200);
    });

    it('a love given before the report cannot be accepted: gone, never a like with no match', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(viewer, photo.id, true, true).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      await h.vote(bea, mine.id, true).expect(404);
      expect(await h.row(bea.id, viewer.id)).toBeNull();
    });

    it('undoing a vote on someone who then reported me answers as if they were gone', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(viewer, photo.id, false).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(bea.auth)
        .send({ photoId: mine.id, reason: 'SPAM' })
        .expect(204);
      await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth).expect(404);
      expect(await h.row(viewer.id, bea.id)).not.toBeNull();
    });

    it('a love to someone who reported me is refused, not spent and not told to them', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(viewer.id);
      const beaPhoto = await h.photo(bea.id);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(bea.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      const told = noticesTo(bea.id, 'loved');
      await h.vote(viewer, beaPhoto.id, true, true).expect(404);
      expect(await h.row(viewer.id, bea.id)).toBeNull();
      const me = await request(h.server()).get('/v1/swipe/me').set(viewer.auth).expect(200);
      expect(me.body.superLikesLeft).toBe(3);
      expect(told()).toBe(0);
    });

    it('does not end a living match', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(bea, mine.id, true).expect(200);
      await h.vote(viewer, photo.id, true).expect(200);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      expect(await h.matchBetween(viewer, bea)).not.toBeNull();
      expect((await h.row(viewer.id, bea.id))?.reportedAt).not.toBeNull();
    });

    it('a person who reported me is not shown to me, and they see me as before', async () => {
      const country = await h.newCountry();
      const a = await h.member('Ana', { country, onlyCountry: true });
      const b = await h.member('Bea', { country, onlyCountry: true });
      const photoA = await h.photo(a.id);
      const photoB = await h.photo(b.id);
      expect(await h.inDeck(b, a)).toBe(true);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(a.auth)
        .send({ photoId: photoB.id, reason: 'SPAM' })
        .expect(204);
      expect(await h.inDeck(b, a)).toBe(false);
      expect(await h.inDeck(a, b)).toBe(false);
      expect(photoA.id).toBeDefined();
    });

    it('a photo report that hides the photo still marks the person', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: photo.id, reason: 'MINOR' })
        .expect(204);
      expect((await h.prisma.swipePhoto.findUnique({ where: { id: photo.id } }))?.status).toBe(
        'HIDDEN',
      );
      expect((await h.row(viewer.id, bea.id))?.reportedAt).not.toBeNull();
    });
  });

  describe('row 12: a photo deleted, hidden or moved after the vote', () => {
    it('the vote and the match stay, a stale photo is a 404 and the person comes in the next deck', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const stale = await h.photo(bea.id, { age: DAY });
      const kept = await h.photo(bea.id);
      const mine = await h.photo(viewer.id);
      // The viewer's deck is shown with `stale`; before they vote, it is hidden, moved or deleted.
      for (const change of ['hidden', 'moved', 'deleted'] as const) {
        const photo = await h.photo(bea.id, { age: 2 * DAY });
        if (change === 'hidden')
          await h.prisma.swipePhoto.update({ where: { id: photo.id }, data: { status: 'HIDDEN' } });
        if (change === 'moved')
          await h.prisma.swipePhoto.update({ where: { id: photo.id }, data: { inAlbum: true } });
        if (change === 'deleted') await h.prisma.swipePhoto.delete({ where: { id: photo.id } });
        await h.vote(viewer, photo.id, true).expect(404);
        expect(await h.row(viewer.id, bea.id)).toBeNull();
        expect(await h.inDeck(viewer, bea)).toBe(true);
      }
      // The next deck's card carries the photos that are still there.
      const card = (await h.deck(viewer)).find((candidate) => candidate.nickname === bea.nickname)!;
      expect(card.photos.map((photo) => photo.id)).toEqual([kept.id, stale.id]);
      // Vote and match, then the photos go: both stay.
      await h.vote(bea, mine.id, true).expect(200);
      const res = await h.vote(viewer, kept.id, true).expect(200);
      expect(res.body.match).not.toBeNull();
      await h.prisma.swipePhoto.update({ where: { id: kept.id }, data: { status: 'HIDDEN' } });
      await h.prisma.swipePhoto.delete({ where: { id: stale.id } });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      expect(await h.matchBetween(viewer, bea)).not.toBeNull();
    });

    it('a report of a photo deleted meanwhile is refused with nothing written, not a foreign-key error', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.prisma.swipePhoto.delete({ where: { id: photo.id } });
      const made = await h.photoStore.reportPhoto(
        {
          reporterId: viewer.id,
          reportedId: bea.id,
          photoId: photo.id,
          reason: 'SPAM',
          createdAt: new Date(),
        },
        false,
      );
      expect(made).toBeNull();
      expect(await h.row(viewer.id, bea.id)).toBeNull();
      expect(await h.prisma.swipeReport.count({ where: { reporterId: viewer.id } })).toBe(0);
    });

    it('deleting the photo that was liked keeps the like (it used to cascade)', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const liked = await h.photo(bea.id);
      await h.photo(bea.id);
      await h.vote(viewer, liked.id, true).expect(200);
      await h.prisma.swipePhoto.delete({ where: { id: liked.id } });
      expect(await h.row(viewer.id, bea.id)).toMatchObject({ like: true });
      expect(await h.inDeck(viewer, bea)).toBe(false);
    });
  });

  describe('row 13: a match that ended is never made again by a vote', () => {
    it('is out of the deck, a vote is recorded false and an undo is a 409; Now may make it again', async () => {
      const country = await h.newCountry();
      const a = await h.member('Ana', { country, onlyCountry: true });
      const b = await h.member('Bea', { country, onlyCountry: true });
      const photoA = await h.photo(a.id);
      const photoB = await h.photo(b.id);
      await h.vote(b, photoA.id, true).expect(200);
      const made = await h.vote(a, photoB.id, true).expect(200);
      await request(h.server())
        .delete(`/v1/swipe/matches/${made.body.match.id}`)
        .set(a.auth)
        .expect(204);
      expect(await h.matchBetween(a, b)).toBeNull();
      expect(await h.inDeck(a, b)).toBe(false);
      expect(await h.inDeck(b, a)).toBe(false);
      const again = await h.vote(a, photoB.id, true).expect(200);
      expect(again.body).toEqual({ match: null, recorded: false });
      const back = await h.vote(b, photoA.id, true).expect(200);
      expect(back.body).toEqual({ match: null, recorded: false });
      expect(await h.matchBetween(a, b)).toBeNull();
      await request(h.server()).post('/v1/swipe/votes/undo').set(a.auth).expect(409);
      // `createMatch` (Now) does not look at `matchedAt`: a new interest of both is a new match.
      expect(await h.repository.createMatch(a.id, b.id)).not.toBeNull();
    });

    it('a match with no vote behind it (made by Now) still writes matchedAt on both rows, out of the numbers', async () => {
      const a = await h.member('Ana');
      const b = await h.member('Bea');
      const match = await h.repository.createMatch(a.id, b.id);
      expect(match).not.toBeNull();
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        expect(await h.row(from.id, to.id)).toMatchObject({ like: false, synthetic: true });
        expect((await h.row(from.id, to.id))?.matchedAt).not.toBeNull();
      }
      const stats = await request(h.server()).get('/v1/swipe/stats').set(a.auth).expect(200);
      expect(stats.body.week).toMatchObject({ views: 0, likes: 0, loves: 0 });
    });
  });

  describe('row 14: block, then unblock', () => {
    it('the deck is as the votes say', async () => {
      const country = await h.newCountry();
      const viewer = await h.member('Vi', { country, onlyCountry: true });
      const liked = await h.member('Liked', { country });
      const fresh = await h.member('Fresh', { country });
      const likedPhoto = await h.photo(liked.id);
      await h.photo(fresh.id);
      await h.vote(viewer, likedPhoto.id, true).expect(200);
      for (const person of [liked, fresh]) await h.safety.block(viewer.id, person.id, 'SWIPE');
      expect(await h.inDeck(viewer, liked)).toBe(false);
      expect(await h.inDeck(viewer, fresh)).toBe(false);
      for (const person of [liked, fresh]) await h.safety.unblock(viewer.id, person.id);
      // The voted one stays out (the vote counts); the one never voted on is back.
      expect(await h.inDeck(viewer, liked)).toBe(false);
      expect(await h.inDeck(viewer, fresh)).toBe(true);
    });

    it('a block that ends a match does not let the vote make it again', async () => {
      const country = await h.newCountry();
      const a = await h.member('Ana', { country, onlyCountry: true });
      const b = await h.member('Bea', { country, onlyCountry: true });
      const photoA = await h.photo(a.id);
      const photoB = await h.photo(b.id);
      await h.vote(b, photoA.id, true).expect(200);
      await h.vote(a, photoB.id, true).expect(200);
      await h.safety.block(a.id, b.id, 'SWIPE');
      expect(await h.matchBetween(a, b)).toBeNull();
      await h.safety.unblock(a.id, b.id);
      expect(await h.inDeck(a, b)).toBe(false);
      const res = await h.vote(a, photoB.id, true).expect(200);
      expect(res.body).toEqual({ match: null, recorded: false });
      expect(await h.matchBetween(a, b)).toBeNull();
    });
  });

  describe('row 15: an account deleted', () => {
    it('a vote on someone whose account is gone is a 404, never a 500', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.prisma.user.delete({ where: { id: bea.id } });
      expect((await h.vote(viewer, photo.id, true)).status).toBe(404);
    });

    it('takes the person with every vote they gave and got', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const mine = await h.photo(viewer.id);
      const photo = await h.photo(bea.id);
      await h.vote(bea, mine.id, true).expect(200);
      await h.vote(viewer, photo.id, true).expect(200);
      expect(
        await h.prisma.swipePersonVote.count({
          where: { OR: [{ voterId: bea.id }, { ownerId: bea.id }] },
        }),
      ).toBe(2);
      await h.prisma.user.delete({ where: { id: bea.id } });
      expect(
        await h.prisma.swipePersonVote.count({
          where: { OR: [{ voterId: bea.id }, { ownerId: bea.id }] },
        }),
      ).toBe(0);
      expect(await h.row(viewer.id, bea.id)).toBeNull();
    });
  });

  describe('row 16: the old page against this API', () => {
    it('reads the card, the vote and the undo as before, and my photos with likes at 0', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      await h.photo(bea.id, { age: DAY });
      const card = (await h.deck(viewer)).find((candidate) => candidate.nickname === bea.nickname)!;
      // Everything the old page read is there, with the same types.
      expect(card).toMatchObject({
        id: photo.id,
        ref: photo.ref,
        width: 10,
        height: 10,
        nickname: bea.nickname,
        gender: null,
        interests: [],
        bio: null,
        verified: false,
        lovesYou: false,
      });
      // It votes with the card's `id` (the first photo) and reads only `match`.
      const voted = await h.vote(viewer, card.id, true).expect(200);
      expect(voted.body.match).toBeNull();
      // A second tab, with the other photo of the same person: nothing new.
      expect((await h.vote(viewer, card.photos[1]!.id, true).expect(200)).body.recorded).toBe(
        false,
      );
      const undone = await request(h.server())
        .post('/v1/swipe/votes/undo')
        .set(viewer.auth)
        .expect(200);
      expect(undone.body.card).toMatchObject({
        id: photo.id,
        ref: photo.ref,
        nickname: bea.nickname,
      });
      const mine = await request(h.server()).get('/v1/swipe/photos').set(bea.auth).expect(200);
      expect(mine.body.items).toHaveLength(2);
      for (const item of mine.body.items) expect(item.likes).toBe(0);
    });

    it('the admin photo list and the export no longer show likes per photo; the export counts people', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const one = await h.photo(bea.id);
      await h.photo(bea.id);
      await h.vote(viewer, one.id, true).expect(200);
      // A person only reported is no like: the row made for it is not counted.
      const stranger = await owner('Cai');
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer.auth)
        .send({ photoId: (await h.photo(stranger.id)).id, reason: 'SPAM' })
        .expect(204);
      const list = await request(h.server())
        .get('/v1/admin/swipe/photos?status=LIVE')
        .set(admin.auth)
        .expect(200);
      const shown = list.body.items.find((item: { id: string }) => item.id === one.id);
      expect(shown).toBeDefined();
      expect(shown).not.toHaveProperty('likes');
      const exported = await request(h.server())
        .get('/v1/auth/me/export')
        .set(viewer.auth)
        .expect(200);
      expect(exported.body.swipe.likesGiven).toBe(1);
      const beaExport = await request(h.server())
        .get('/v1/auth/me/export')
        .set(bea.auth)
        .expect(200);
      expect(beaExport.body.swipe.photos).toHaveLength(2);
      for (const photo of beaExport.body.swipe.photos) expect(photo).not.toHaveProperty('likes');
      expect(h.app.get(AccountRepository)).toBeDefined();
    });
  });

  describe('the deck and the rule agree', () => {
    it('on every combination of like, return date, report and match', async () => {
      const { viewer, owner } = await scene();
      const now = new Date();
      const dates = {
        none: null,
        past: new Date(now.getTime() - 1000),
        future: new Date(now.getTime() + DAY),
      };
      let expectedOut = 0;
      const shown: string[] = [];
      for (const like of [true, false]) {
        for (const returns of ['none', 'past', 'future'] as const) {
          for (const reported of [false, true]) {
            for (const matched of [false, true]) {
              const person = await owner(
                `C${like ? 1 : 0}${returns[0]}${reported ? 1 : 0}${matched ? 1 : 0}`,
              );
              await h.photo(person.id);
              await h.prisma.swipePersonVote.create({
                data: {
                  voterId: viewer.id,
                  ownerId: person.id,
                  like,
                  returnsAt: like ? null : dates[returns],
                  reportedAt: reported ? now : null,
                  matchedAt: matched ? now : null,
                },
              });
              const counts = like || returns !== 'past' || reported || matched;
              if (counts) expectedOut += 1;
              else shown.push(person.nickname);
            }
          }
        }
      }
      const cards = (await h.deck(viewer)).map((card) => card.nickname);
      // Only a pass that has come back and nothing else is in the deck.
      expect(cards.toSorted()).toEqual(shown.toSorted());
      expect(expectedOut + shown.length).toBe(24);
      expect(shown).toHaveLength(1);
    });
  });

  describe('the week and the loves', () => {
    it('count people who voted, likes and loves; rows made for a report or a match are no vote', async () => {
      const { viewer, owner } = await scene();
      const bea = await owner('Bea');
      const photo = await h.photo(bea.id);
      const fans = [await owner('F1'), await owner('F2'), await owner('F3'), await owner('F4')];
      await h.vote(fans[0]!, photo.id, true, true).expect(200);
      await h.vote(fans[1]!, photo.id, true).expect(200);
      await h.vote(fans[2]!, photo.id, false).expect(200);
      // Someone who only reported (a row that is no vote).
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(fans[3]!.auth)
        .send({ photoId: photo.id, reason: 'SPAM' })
        .expect(204);
      const stats = await request(h.server()).get('/v1/swipe/stats').set(bea.auth).expect(200);
      expect(stats.body.week).toEqual({ views: 3, likes: 2, loves: 1, matches: 0 });
      expect(viewer.id).toBeDefined();
    });

    it('a match is counted as a match, not as two more votes', async () => {
      const a = await h.member('Ana');
      const b = await h.member('Bea');
      const photoA = await h.photo(a.id);
      const photoB = await h.photo(b.id);
      await h.vote(b, photoA.id, true).expect(200);
      await h.vote(a, photoB.id, true).expect(200);
      const stats = await request(h.server()).get('/v1/swipe/stats').set(a.auth).expect(200);
      expect(stats.body.week).toEqual({ views: 1, likes: 1, loves: 0, matches: 1 });
    });
  });
});
