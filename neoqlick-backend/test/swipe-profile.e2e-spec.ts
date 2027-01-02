import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { boot, type Harness, type Person } from './votes-harness.js';

/** What a client sees of an answer, without what only says which request it was. */
function answer(res: request.Response) {
  const {
    instance: _instance,
    requestId: _requestId,
    ...body
  } = res.body as Record<string, unknown>;
  const headers = Object.fromEntries(
    Object.entries(res.headers).filter(
      ([name]) => !/^(date|etag|x-request-id|content-length)$|^x-ratelimit/i.test(name),
    ),
  );
  return { status: res.status, body, headers };
}

/** Every SQL statement the driver is given, as text (what a request really costs). */
function recordSql() {
  let seen: string[] = [];
  const original = Client.prototype.query as unknown as (...args: unknown[]) => unknown;
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    const first = args[0] as string | { text?: string };
    seen.push((typeof first === 'string' ? first : (first.text ?? '')).trim());
    return original.apply(this, args);
  } as never);
  return {
    clear: () => {
      seen = [];
    },
    statements: () => seen.toSorted(),
    restore: () => spy.mockRestore(),
  };
}

/**
 * A person's profile page: `GET /swipe/people/:username`. Every row of the
 * table, the one answer of every no, the limits (the 404 count is kept in the database), and what
 * the card of the deck gained. The block from a page is in `swipe-profile-block.e2e-spec.ts`.
 */
describe('Swipe: a person page (e2e)', () => {
  let h: Harness;
  const made: string[] = [];
  const YEAR = new Date().getUTCFullYear();
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;

  const forget = () =>
    h.prisma.user.deleteMany({ where: { email: { startsWith: 'e2e-votes-swp' } } });

  beforeAll(async () => {
    h = await boot();
    await forget();
  });

  afterAll(async () => {
    await forget();
    await h.close();
  });

  async function member(label: string, extra: Parameters<Harness['member']>[1] = {}) {
    const person = await h.member(`swp${label}`, extra);
    made.push(person.id);
    return person;
  }

  /** A person with one live public photo: the usual way to be seen. */
  async function shown(label: string, extra: Parameters<Harness['member']>[1] = {}) {
    const person = await member(label, extra);
    const photo = await h.photo(person.id);
    return { person, photo };
  }

  const page = (who: Person, name: string) =>
    request(h.server())
      .get(`/v1/swipe/people/${encodeURIComponent(name)}`)
      .set(who.auth);

  const matchOf = (a: Person, b: Person) => {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    return h.prisma.swipeMatch.create({ data: { userAId, userBId } });
  };

  const reported = (reporter: Person, reportedId: string) =>
    h.prisma.swipePersonVote.create({
      data: {
        voterId: reporter.id,
        ownerId: reportedId,
        like: false,
        synthetic: true,
        reportedAt: new Date(),
      },
    });

  const missesOf = async (who: Person) =>
    h.prisma.swipeProfile.findUniqueOrThrow({
      where: { userId: who.id },
      select: { profileMisses: true, profileMissesSince: true, updatedAt: true },
    });

  const PAGE_KEYS = [
    'age',
    'alsoOn',
    'bio',
    'canVote',
    'country',
    'flashHighlights',
    'gender',
    'highlights',
    'interests',
    'liveId',
    'lovesYou',
    'matchId',
    'nickname',
    'photos',
    'verified',
  ];

  describe('who sees what', () => {
    it('a person with a live public photo: the page, with exactly these fields', async () => {
      const viewer = await member('v');
      const { person } = await shown('a', { gender: 'WOMAN', country: 'ES' });
      const newest = await h.photo(person.id);
      const oldest = await h.photo(person.id, { age: 60_000 });
      await h.photo(person.id, { inAlbum: true });
      await h.photo(person.id, { status: 'HIDDEN' });
      await h.photo(person.id, { status: 'REJECTED' });
      const gone = await h.photo(person.id);
      await h.prisma.swipePhoto.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
      await h.prisma.swipeProfile.update({
        where: { userId: person.id },
        data: { bio: 'hola', interests: ['music'], seeking: ['MAN'] },
      });
      await h.prisma.adultVerification.create({
        data: { userId: person.id, status: 'APPROVED' },
      });
      const res = await page(viewer, person.nickname).expect(200);
      expect(Object.keys(res.body).toSorted()).toEqual(PAGE_KEYS);
      expect(res.body).toMatchObject({
        nickname: person.nickname,
        verified: true,
        age: YEAR - 1990,
        gender: 'WOMAN',
        country: 'ES',
        interests: ['music'],
        bio: 'hola',
        lovesYou: false,
        canVote: true,
        matchId: null,
      });
      expect(res.body.mine).toBeUndefined();
      const photos = res.body.photos as Array<Record<string, unknown>>;
      expect(photos).toHaveLength(3);
      expect(photos.map((photo) => Object.keys(photo).toSorted())).toEqual([
        ['height', 'id', 'ref', 'width'],
        ['height', 'id', 'ref', 'width'],
        ['height', 'id', 'ref', 'width'],
      ]);
      expect(photos[2]!.id).toBe(oldest.id);
      expect(photos.map((photo) => photo.id)).toContain(newest.id);
      // Nothing that says who they are beyond the name: no id, nothing they look for.
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(person.id);
      expect(text).not.toContain('seeking');
      expect(res.headers['cache-control']).toBe('no-store, private');
    });

    it('all their live public photos, past ten, newest first (the deck card keeps to the ten newest)', async () => {
      const viewer = await member('v');
      const person = await member('ten');
      const ids: string[] = [];
      for (let index = 0; index < 12; index += 1) {
        ids.push((await h.photo(person.id, { age: index * 1000 })).id);
      }
      const res = await page(viewer, person.nickname).expect(200);
      expect((res.body.photos as Array<{ id: string }>).map((photo) => photo.id)).toEqual(ids);
    });

    it('all their highlighted album photos, past ten', async () => {
      const viewer = await member('v');
      const person = await member('hl');
      await h.photo(person.id);
      const ids: string[] = [];
      for (let index = 0; index < 12; index += 1) {
        const photo = await h.photo(person.id, { inAlbum: true, age: index * 1000 });
        await h.prisma.swipePhoto.update({ where: { id: photo.id }, data: { highlight: true } });
        ids.push(photo.id);
      }
      const res = await page(viewer, person.nickname).expect(200);
      expect((res.body.highlights as Array<{ id: string }>).map((photo) => photo.id)).toEqual(ids);
    });

    it('the age is the birth year and nothing without one; the country and gender may be none', async () => {
      const viewer = await member('v');
      const { person } = await shown('na');
      await h.prisma.swipeProfile.update({
        where: { userId: person.id },
        data: { birthYear: null },
      });
      const res = await page(viewer, person.nickname).expect(200);
      expect(res.body).toMatchObject({ age: null, gender: null, country: null });
    });

    it('the name is looked up in lower case, as usernames are stored', async () => {
      const viewer = await member('v');
      const { person } = await shown('up');
      expect((await page(viewer, person.nickname.toUpperCase())).status).toBe(200);
    });

    it('"loves you" is the person who gave me a love', async () => {
      const viewer = await member('v');
      const { person } = await shown('lv');
      await h.prisma.swipePersonVote.create({
        data: { voterId: person.id, ownerId: viewer.id, like: true, superLike: true },
      });
      expect((await page(viewer, person.nickname).expect(200)).body.lovesYou).toBe(true);
      const other = await member('v2');
      expect((await page(other, person.nickname).expect(200)).body.lovesYou).toBe(false);
    });

    it('canVote is true only where a vote would be recorded', async () => {
      const viewer = await member('v');
      const fresh = (await shown('cv1')).person;
      const liked = (await shown('cv2')).person;
      const waiting = (await shown('cv3')).person;
      const back = (await shown('cv4')).person;
      const ended = (await shown('cv5')).person;
      const reportedByMe = (await shown('cv6')).person;
      const now = Date.now();
      await h.prisma.swipePersonVote.createMany({
        data: [
          { voterId: viewer.id, ownerId: liked.id, like: true },
          { voterId: viewer.id, ownerId: waiting.id, like: false, returnsAt: new Date(now + DAY) },
          { voterId: viewer.id, ownerId: back.id, like: false, returnsAt: new Date(now - HOUR) },
          {
            voterId: viewer.id,
            ownerId: ended.id,
            like: false,
            returnsAt: new Date(now - HOUR),
            synthetic: true,
            matchedAt: new Date(now - HOUR),
          },
          {
            voterId: viewer.id,
            ownerId: reportedByMe.id,
            like: false,
            synthetic: true,
            reportedAt: new Date(now - HOUR),
          },
        ],
      });
      const can = async (who: Person) =>
        (await request(h.server()).get(`/v1/swipe/people/${who.nickname}`).set(viewer.auth)).body
          .canVote;
      expect([
        await can(fresh),
        await can(liked),
        await can(waiting),
        await can(back),
        await can(ended),
      ]).toEqual([true, false, false, true, false]);
      expect((await page(viewer, reportedByMe.nickname)).status).toBe(404);
    });

    it('"loves you" is gone once the two matched, living or ended', async () => {
      const viewer = await member('v');
      const ended = (await shown('lm1')).person;
      const living = (await shown('lm2')).person;
      const at = new Date();
      await h.prisma.swipePersonVote.createMany({
        data: [
          { voterId: ended.id, ownerId: viewer.id, like: true, superLike: true, matchedAt: at },
          { voterId: viewer.id, ownerId: ended.id, like: false, synthetic: true, matchedAt: at },
          { voterId: living.id, ownerId: viewer.id, like: true, superLike: true, matchedAt: at },
        ],
      });
      await matchOf(viewer, living);
      expect((await page(viewer, ended.nickname).expect(200)).body.lovesYou).toBe(false);
      expect((await page(viewer, living.nickname).expect(200)).body.lovesYou).toBe(false);
    });

    it('age and country only for a person who accepted the rules that show them', async () => {
      const country = await h.newCountry();
      const viewer = await member('v', { country, onlyCountry: true });
      const old = await shown('ag1', { country });
      const newer = await shown('ag2', { country });
      await h.prisma.swipeProfile.update({
        where: { userId: old.person.id },
        data: { termsVersion: '2026-12-01.1' },
      });
      const seen = async (who: Person) => (await page(viewer, who.nickname).expect(200)).body;
      expect(await seen(old.person)).toMatchObject({ age: null, country: null });
      expect(await seen(newer.person)).toMatchObject({ age: YEAR - 1990, country });
      // The card of the deck, and the undo's card, say the same.
      const cards = await h.deck(viewer);
      const byName = (who: Person) => cards.find((card) => card.nickname === who.nickname)!;
      expect(byName(old.person)).toMatchObject({ age: null, country: null });
      expect(byName(newer.person)).toMatchObject({ age: YEAR - 1990, country });
      await h.vote(viewer, old.photo.id, false).expect(200);
      const undone = await request(h.server()).post('/v1/swipe/votes/undo').set(viewer.auth);
      expect(undone.body.card).toMatchObject({
        nickname: old.person.nickname,
        age: null,
        country: null,
      });
    });

    it('my own page, also with no photo: mine, and no vote', async () => {
      const me = await member('me');
      const res = await page(me, me.nickname).expect(200);
      expect(Object.keys(res.body).toSorted()).toEqual([...PAGE_KEYS, 'mine'].toSorted());
      expect(res.body).toMatchObject({
        mine: true,
        canVote: false,
        matchId: null,
        lovesYou: false,
        photos: [],
      });
      await h.photo(me.id);
      await h.photo(me.id, { inAlbum: true });
      expect((await page(me, me.nickname).expect(200)).body.photos).toHaveLength(1);
    });

    it('a living match: the page with or without photos, to talk and not to vote', async () => {
      const viewer = await member('v');
      const bare = await member('bare');
      const matchA = await matchOf(viewer, bare);
      const withPhotos = (await shown('mp')).person;
      const matchB = await matchOf(viewer, withPhotos);
      expect(
        await page(viewer, bare.nickname)
          .expect(200)
          .then((res) => res.body),
      ).toMatchObject({
        canVote: false,
        matchId: matchA.id,
        photos: [],
      });
      const res = await page(viewer, withPhotos.nickname).expect(200);
      expect(res.body).toMatchObject({ canVote: false, matchId: matchB.id });
      expect(res.body.photos).toHaveLength(1);
      // The other side sees the same match.
      expect((await page(bare, viewer.nickname).expect(200)).body.matchId).toBe(matchA.id);
    });

    it('a report of either one leaves a living match as it is', async () => {
      const viewer = await member('v');
      const { person } = await shown('rm');
      await matchOf(viewer, person);
      await reported(viewer, person.id);
      await reported(person, viewer.id);
      expect((await page(viewer, person.nickname)).status).toBe(200);
    });

    it('whoever I passed, liked or loved is still a page (a vote does not hide anyone)', async () => {
      const viewer = await member('v');
      const passed = (await shown('ps')).person;
      const liked = (await shown('lk')).person;
      await h.prisma.swipePersonVote.createMany({
        data: [
          {
            voterId: viewer.id,
            ownerId: passed.id,
            like: false,
            returnsAt: new Date(Date.now() + DAY),
          },
          { voterId: viewer.id, ownerId: liked.id, like: true },
        ],
      });
      expect((await page(viewer, passed.nickname)).status).toBe(200);
      expect((await page(viewer, liked.nickname)).status).toBe(200);
    });

    it('my filters do not hide anyone: another gender, another age, another country', async () => {
      const country = await h.newCountry();
      const viewer = await member('v', { gender: 'MAN', country, onlyCountry: true });
      const { person } = await shown('fl', { gender: 'WOMAN', country: 'ZZ' });
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { seeking: ['MAN'], ageMin: 18, ageMax: 20 },
      });
      expect((await page(viewer, person.nickname)).status).toBe(200);
    });

    it('an administrator sees what a member sees: a hidden person is a 404 to them too', async () => {
      const admin = await member('adm', { role: 'ADMIN' });
      const bare = await member('bare');
      const { person } = await shown('seen');
      expect((await page(admin, person.nickname)).status).toBe(200);
      expect((await page(admin, bare.nickname)).status).toBe(404);
    });
  });

  describe('every no is one answer', () => {
    /** What each row makes: the name to ask for, as seen by `viewer`. */
    const rows: Array<[string, (viewer: Person) => Promise<string>]> = [
      ['a name nobody has', async () => `nobody_${randomUUID().slice(0, 8)}`],
      ['a name that is no name', async () => `a.b-${randomUUID().slice(0, 4)}`],
      [
        'a name this person gave up for another (held or old)',
        async () => {
          const { person } = await shown('old');
          await h.prisma.user.update({
            where: { id: person.id },
            data: { username: `new_${randomUUID().slice(0, 8)}` },
          });
          return person.nickname;
        },
      ],
      [
        'a deleted account',
        async () => {
          const { person } = await shown('del');
          await h.prisma.user.delete({ where: { id: person.id } });
          return person.nickname;
        },
      ],
      [
        'an inactive account',
        async () => {
          const { person } = await shown('ina');
          await h.prisma.user.update({ where: { id: person.id }, data: { isActive: false } });
          return person.nickname;
        },
      ],
      [
        'a suspended person',
        async () => {
          const { person } = await shown('sus');
          await h.prisma.swipeProfile.update({
            where: { userId: person.id },
            data: { suspendedAt: new Date(), suspendedUntil: null },
          });
          return person.nickname;
        },
      ],
      [
        'a shared suspension',
        async () => {
          const { person } = await shown('shs');
          await h.prisma.adultSuspension.create({
            data: { userId: person.id, category: 'MINOR', sourceApp: 'CRUISING', reason: 'test' },
          });
          return person.nickname;
        },
      ],
      [
        'someone I blocked',
        async (viewer) => {
          const { person } = await shown('bkm');
          await h.prisma.swipeBlock.create({
            data: { blockerId: viewer.id, blockedId: person.id },
          });
          return person.nickname;
        },
      ],
      [
        'someone who blocked me',
        async (viewer) => {
          const { person } = await shown('bkt');
          await h.prisma.swipeBlock.create({
            data: { blockerId: person.id, blockedId: viewer.id },
          });
          return person.nickname;
        },
      ],
      [
        'someone who blocked me and is live',
        async (viewer) => {
          const { person } = await shown('bkl');
          await h.prisma.swipeBlock.create({
            data: { blockerId: person.id, blockedId: viewer.id },
          });
          await h.prisma.swipeLiveStream.create({ data: { hostId: person.id, title: '' } });
          return person.nickname;
        },
      ],
      [
        'an account that never entered Swipe',
        async () => {
          const name = `swpne_${randomUUID().slice(0, 8)}`;
          const user = await h.prisma.user.create({
            data: {
              email: `e2e-votes-swpne-${name}@neoqlick.test`,
              name,
              passwordHash: 'x',
              username: name,
            },
          });
          made.push(user.id);
          await h.photo(user.id);
          return name;
        },
      ],
      ['a person with no photo and no match', async () => (await member('nop')).nickname],
      [
        'a person with only an album photo',
        async () => {
          const person = await member('alb');
          await h.photo(person.id, { inAlbum: true });
          return person.nickname;
        },
      ],
      [
        'a person with only a hidden, a rejected or a deleted photo',
        async () => {
          const person = await member('hid');
          await h.photo(person.id, { status: 'HIDDEN' });
          await h.photo(person.id, { status: 'REJECTED' });
          const gone = await h.photo(person.id);
          await h.prisma.swipePhoto.update({
            where: { id: gone.id },
            data: { deletedAt: new Date() },
          });
          return person.nickname;
        },
      ],
      ['a name with a null byte', async () => `nobody\u0000${randomUUID().slice(0, 4)}`],
      ['a name with characters no username has', async () => 'ñandú pérez/..'],
      [
        'a person I reported (no match)',
        async (viewer) => {
          const { person } = await shown('irp');
          await reported(viewer, person.id);
          return person.nickname;
        },
      ],
      [
        'a person who reported me (no match)',
        async (viewer) => {
          const { person } = await shown('trp');
          await reported(person, viewer.id);
          return person.nickname;
        },
      ],
      [
        'a matched person who is suspended',
        async (viewer) => {
          const { person } = await shown('msu');
          await matchOf(viewer, person);
          await h.prisma.swipeProfile.update({
            where: { userId: person.id },
            data: { suspendedAt: new Date(), suspendedUntil: null },
          });
          return person.nickname;
        },
      ],
      [
        'a matched person who blocked me (a match that survived)',
        async (viewer) => {
          const { person } = await shown('mbl');
          await matchOf(viewer, person);
          await h.prisma.swipeBlock.create({
            data: { blockerId: person.id, blockedId: viewer.id },
          });
          return person.nickname;
        },
      ],
    ];

    it('the body and the headers of every 404 are equal, and each costs the same reads', async () => {
      const spies = (
        [
          ['user', 'findUnique'],
          ['swipeProfile', 'findUnique'],
          ['adultVerification', 'findUnique'],
          ['swipeBlock', 'count'],
          ['adultSuspension', 'count'],
          ['swipeMatch', 'findUnique'],
          ['swipePersonVote', 'findMany'],
          ['swipePhoto', 'findMany'],
        ] as const
      ).map(([model, method]) =>
        vi.spyOn(
          h.prisma[model] as unknown as Record<string, (...args: unknown[]) => unknown>,
          method,
        ),
      );
      const sql = recordSql();
      const answers: Array<{
        label: string;
        out: ReturnType<typeof answer>;
        reads: number[];
        statements: string[];
      }> = [];
      for (const [label, make] of rows) {
        const viewer = await member('v');
        const name = await make(viewer);
        for (const spy of spies) spy.mockClear();
        sql.clear();
        const res = await page(viewer, name);
        answers.push({
          label,
          out: answer(res),
          reads: spies.map((spy) => spy.mock.calls.length),
          statements: sql.statements(),
        });
        // Each one was counted, once, against the member's day.
        expect({ label, misses: (await missesOf(viewer)).profileMisses }).toEqual({
          label,
          misses: 1,
        });
      }
      const [first] = answers;
      expect(first!.out.status).toBe(404);
      for (const next of answers) {
        expect({
          label: next.label,
          out: next.out,
          reads: next.reads,
          statements: next.statements,
        }).toEqual({
          label: next.label,
          out: first!.out,
          reads: first!.reads,
          statements: first!.statements,
        });
      }
      // A yes is the same reads, and no count.
      const viewer = await member('v');
      const { person } = await shown('yes');
      for (const spy of spies) spy.mockClear();
      sql.clear();
      expect((await page(viewer, person.nickname)).status).toBe(200);
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual(first!.reads);
      // The same statements, but the one that counts a miss.
      expect(sql.statements().filter((text) => !text.startsWith('UPDATE swipe_profiles'))).toEqual(
        first!.statements.filter((text) => !text.startsWith('UPDATE swipe_profiles')),
      );
      // The same with its owner live, which only a yes says.
      const live = await h.prisma.swipeLiveStream.create({
        data: { hostId: person.id, title: '' },
      });
      sql.clear();
      const ringed = await page(viewer, person.nickname);
      expect(ringed.body.liveId).toBe(live.id);
      expect(sql.statements().filter((text) => !text.startsWith('UPDATE swipe_profiles'))).toEqual(
        first!.statements.filter((text) => !text.startsWith('UPDATE swipe_profiles')),
      );
      await h.prisma.swipeLiveStream.delete({ where: { id: live.id } });
      sql.restore();
      expect((await missesOf(viewer)).profileMisses).toBeNull();
      vi.restoreAllMocks();
    });

    it('a name longer than any username is a 400 about the request, not a lookup', async () => {
      const viewer = await member('v');
      expect((await page(viewer, 'x'.repeat(101))).status).toBe(400);
      expect((await missesOf(viewer)).profileMisses).toBeNull();
    });
  });

  describe("the viewer's gate comes before the name", () => {
    it('signed out: 401', async () => {
      expect((await request(h.server()).get('/v1/swipe/people/anyone')).status).toBe(401);
    });

    it('not entered Swipe: 409; old terms: 409; suspended: 403; the name is not looked up', async () => {
      const lookup = vi.spyOn(h.repository, 'personFacts');
      const { person } = await shown('gt');
      const stranger = await h.prisma.user.create({
        data: {
          email: `e2e-votes-swpgate-${randomUUID().slice(0, 6)}@neoqlick.test`,
          name: 'gate',
          passwordHash: 'x',
          username: `swpgate_${randomUUID().slice(0, 6)}`,
        },
      });
      made.push(stranger.id);
      const token = (await import('@nestjs/jwt')).JwtService;
      const auth = {
        Authorization: `Bearer ${await h.app
          .get(token)
          .signAsync({ sub: stranger.id, email: stranger.email, name: 'gate', role: 'CLIENT' })}`,
      };
      await request(h.server()).get(`/v1/swipe/people/${person.nickname}`).set(auth).expect(409);
      const old = await member('old');
      await h.prisma.swipeProfile.update({
        where: { userId: old.id },
        data: { termsVersion: 'old' },
      });
      expect((await page(old, person.nickname)).status).toBe(409);
      const banned = await member('ban');
      await h.prisma.swipeProfile.update({
        where: { userId: banned.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      expect((await page(banned, person.nickname)).status).toBe(403);
      expect(lookup).not.toHaveBeenCalled();
      lookup.mockRestore();
    });
  });

  describe('the limits', () => {
    it('30 a minute per member, also in parallel; another member has their own', async () => {
      const viewer = await member('v');
      const other = await member('v2');
      const { person } = await shown('lm');
      const answers = await Promise.all(
        Array.from({ length: 40 }, () => page(viewer, person.nickname).then((res) => res.status)),
      );
      expect(answers.filter((status) => status === 200)).toHaveLength(30);
      expect(answers.filter((status) => status === 429)).toHaveLength(10);
      expect((await page(other, person.nickname)).status).toBe(200);
      // Hits do not count against the day's misses.
      expect((await missesOf(viewer)).profileMisses).toBeNull();
    });

    it('20 names a day that find nobody; then 429 for any other name, a real one included, after the same reads', async () => {
      const viewer = await member('v');
      const { person } = await shown('real');
      for (let index = 0; index < 20; index += 1) {
        expect((await page(viewer, `nobody_${index}`)).status).toBe(404);
      }
      expect((await missesOf(viewer)).profileMisses).toBe(20);
      const sql = recordSql();
      const bodies = [];
      const reads = [];
      for (const name of ['nobody_x', person.nickname, 'a b\u0000c']) {
        sql.clear();
        const res = await page(viewer, name).expect(429);
        bodies.push(answer(res).body);
        reads.push(sql.statements());
      }
      sql.restore();
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[2]).toEqual(bodies[0]);
      expect(reads[1]).toEqual(reads[0]);
      expect(reads[2]).toEqual(reads[0]);
      expect(reads[0]!.length).toBeGreaterThan(5);
      expect((await missesOf(viewer)).profileMisses).toBe(20);
      // Another member is not touched.
      expect((await page(await member('v2'), person.nickname)).status).toBe(200);
    });

    it('my own page and a living match are neither counted nor cut by the 20', async () => {
      const viewer = await member('v');
      const mate = await member('mate');
      await matchOf(viewer, mate);
      const { person } = await shown('pg');
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { profileMisses: 20, profileMissesSince: new Date(Date.now() - HOUR) },
      });
      expect((await page(viewer, viewer.nickname)).status).toBe(200);
      expect((await page(viewer, mate.nickname)).status).toBe(200);
      expect((await page(viewer, person.nickname)).status).toBe(429);
      expect((await missesOf(viewer)).profileMisses).toBe(20);
      // And with misses left they cost none.
      const fresh = await member('v3');
      await matchOf(fresh, mate);
      expect((await page(fresh, fresh.nickname)).status).toBe(200);
      expect((await page(fresh, mate.nickname)).status).toBe(200);
      expect((await missesOf(fresh)).profileMisses).toBeNull();
    });

    it('in parallel: exactly 20 names are counted, the rest are 429', async () => {
      const viewer = await member('v');
      const statuses = await Promise.all(
        Array.from({ length: 28 }, (_, index) =>
          page(viewer, `nobody_${index}`).then((res) => res.status),
        ),
      );
      expect(statuses.filter((status) => status === 404)).toHaveLength(20);
      expect(statuses.filter((status) => status === 429)).toHaveLength(8);
      expect((await missesOf(viewer)).profileMisses).toBe(20);
    });

    it('with one left, three at once: one 404 and two 429, and the count stops at 20', async () => {
      const viewer = await member('v');
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { profileMisses: 19, profileMissesSince: new Date(Date.now() - HOUR) },
      });
      const statuses = await Promise.all(
        ['n1', 'n2', 'n3'].map((name) => page(viewer, name).then((res) => res.status)),
      );
      expect(statuses.toSorted()).toEqual([404, 429, 429]);
      expect((await missesOf(viewer)).profileMisses).toBe(20);
    });

    it('the day is 24 hours from the first miss: an older count is as good as none and starts again', async () => {
      const viewer = await member('v');
      const since = new Date(Date.now() - DAY - HOUR);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { profileMisses: 20, profileMissesSince: since },
      });
      expect((await page(viewer, 'nobody_again')).status).toBe(404);
      const after = await missesOf(viewer);
      expect(after.profileMisses).toBe(1);
      expect(after.profileMissesSince!.getTime()).toBeGreaterThan(Date.now() - 60_000);
      // Inside the day it goes on counting from where it was.
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { profileMisses: 7, profileMissesSince: new Date(Date.now() - HOUR) },
      });
      expect((await page(viewer, 'nobody_more')).status).toBe(404);
      const counted = await missesOf(viewer);
      expect(counted.profileMisses).toBe(8);
      expect(counted.profileMissesSince!.getTime()).toBeLessThan(Date.now() - 30 * 60 * 1000);
    });

    it('counting writes only the counter: updated_at stays, and nothing else of the profile moves', async () => {
      const viewer = await member('v');
      const before = await h.prisma.swipeProfile.findUniqueOrThrow({
        where: { userId: viewer.id },
      });
      expect((await page(viewer, 'nobody_here')).status).toBe(404);
      const after = await h.prisma.swipeProfile.findUniqueOrThrow({ where: { userId: viewer.id } });
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect({ ...after, profileMisses: null, profileMissesSince: null }).toEqual(before);
      expect(after.profileMisses).toBe(1);
    });

    it('the hourly job clears the counts over 24 hours old, and only those, without touching updated_at', async () => {
      const stale = await member('cs');
      const fresh = await member('cf');
      const now = new Date();
      await h.prisma.swipeProfile.update({
        where: { userId: stale.id },
        data: { profileMisses: 4, profileMissesSince: new Date(now.getTime() - DAY - HOUR) },
      });
      await h.prisma.swipeProfile.update({
        where: { userId: fresh.id },
        data: { profileMisses: 4, profileMissesSince: new Date(now.getTime() - HOUR) },
      });
      const stamps = [(await missesOf(stale)).updatedAt, (await missesOf(fresh)).updatedAt];
      await h.swipe.clearUploadCounters(now);
      expect(await missesOf(stale)).toMatchObject({
        profileMisses: null,
        profileMissesSince: null,
      });
      expect((await missesOf(fresh)).profileMisses).toBe(4);
      expect([(await missesOf(stale)).updatedAt, (await missesOf(fresh)).updatedAt]).toEqual(
        stamps,
      );
    });

    it('is in the export of the account', async () => {
      const viewer = await member('v');
      const since = new Date(Date.now() - HOUR);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { profileMisses: 3, profileMissesSince: since },
      });
      const res = await request(h.server()).get('/v1/auth/me/export').set(viewer.auth).expect(200);
      expect(res.body.swipe.profile).toMatchObject({
        profileMisses: 3,
        profileMissesSince: since.toISOString(),
      });
    });
  });

  describe('the cards of the deck and the old website', () => {
    it('a card gains age and country and loses nothing', async () => {
      const country = await h.newCountry();
      const viewer = await member('v', { country, onlyCountry: true });
      const { person } = await shown('dk', { gender: 'WOMAN', country });
      const cards = await h.deck(viewer);
      const card = cards.find((item) => item.nickname === person.nickname)!;
      expect(Object.keys(card).toSorted()).toEqual(
        [
          'age',
          'bio',
          'country',
          'gender',
          'height',
          'id',
          'interests',
          'liveId',
          'lovesYou',
          'nickname',
          'photos',
          'ref',
          'verified',
          'width',
        ].toSorted(),
      );
      expect(card).toMatchObject({ age: YEAR - 1990, country });
    });

    it("the undo's card says the same, and the matches list is the old one", async () => {
      const country = await h.newCountry();
      const viewer = await member('v', { country, onlyCountry: true });
      const { person, photo } = await shown('un', { country });
      await h.vote(viewer, photo.id, false).expect(200);
      const undone = await request(h.server())
        .post('/v1/swipe/votes/undo')
        .set(viewer.auth)
        .expect(200);
      expect(undone.body.card).toMatchObject({
        nickname: person.nickname,
        age: YEAR - 1990,
        country,
      });
      await matchOf(viewer, person);
      const matches = await request(h.server())
        .get('/v1/swipe/matches')
        .set(viewer.auth)
        .expect(200);
      const item = (matches.body.items as Array<Record<string, unknown>>)[0]!;
      expect(Object.keys(item).toSorted()).toEqual(
        [
          'canCall',
          'createdAt',
          'id',
          'lastMessage',
          'partner',
          'safetyUntil',
          'unread',
        ].toSorted(),
      );
      expect(Object.keys(item.partner as object).toSorted()).toEqual(
        [
          'albumPhotos',
          'bio',
          'gender',
          'interests',
          'liveId',
          'nickname',
          'photoId',
          'verified',
        ].toSorted(),
      );
    });
  });

  it('the terms are 2026-12-27.1, and a website that still sends 2026-12-02.3 cannot accept them', async () => {
    const { SWIPE_TERMS_VERSION } = await import('../src/modules/swipe/swipe.schemas.js');
    expect(SWIPE_TERMS_VERSION).toBe('2026-12-27.1');
    const who = await member('tv');
    await h.prisma.swipeProfile.update({
      where: { userId: who.id },
      data: { termsVersion: 'old' },
    });
    const res = await request(h.server())
      .put('/v1/swipe/me')
      .set(who.auth)
      .send({ acceptTerms: true, consentSpecialData: true, termsVersion: '2026-12-02.3' });
    expect(res.status).toBe(409);
    const status = await request(h.server()).get('/v1/swipe/me').set(who.auth).expect(200);
    expect(status.body).toMatchObject({ onboarded: false, termsVersion: '2026-12-27.1' });
  });
});
