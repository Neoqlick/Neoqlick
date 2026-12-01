import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { boot, type Harness, type Person } from './votes-harness.js';

/**
 * The copy of the migration `swipe_person_votes` (its `copy:begin` .. `copy:end` block, the real
 * text), run against a database with real rows: every statement, in its order, twice. Each run is
 * inside a transaction that is rolled back, so the rows of the tests never reach the other specs.
 */
const migration = readFileSync(
  join(
    import.meta.dirname,
    '..',
    'prisma',
    'migrations',
    '20261201120000_swipe_person_votes',
    'migration.sql',
  ),
  'utf8',
);
const copy = migration.slice(
  migration.indexOf('-- copy:begin') + '-- copy:begin'.length,
  migration.indexOf('-- copy:end'),
);

/** The statements of the block, comments removed, the date of "since" replaced when given. */
function statements(since?: Date): string[] {
  const text = copy
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const dated = since
    ? text.split("TIMESTAMPTZ '-infinity'").join(`TIMESTAMPTZ '${since.toISOString()}'`)
    : text;
  return dated
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

class Rollback extends Error {}

/** The person votes of these people, both ways, in a fixed order. */
async function snapshot(tx: Prisma.TransactionClient, ids: string[]) {
  return tx.swipePersonVote.findMany({
    where: { OR: [{ voterId: { in: ids } }, { ownerId: { in: ids } }] },
    orderBy: [{ voterId: 'asc' }, { ownerId: 'asc' }],
  });
}

const at = (iso: string) => new Date(`2026-${iso}:00Z`);

describe('Swipe person votes: the migration copy (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
  });

  afterAll(async () => {
    await h.close();
  });

  async function legacy() {
    const p = await h.member('P');
    const p1 = await h.photo(p.id);
    const p2 = await h.photo(p.id);
    const p3 = await h.photo(p.id);
    const gone = await h.photo(p.id);
    const people: Record<string, Person> = {};
    for (const name of ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10']) {
      people[name] = await h.member(name);
    }
    const vote = (voter: Person, photoId: string, like: boolean, superLike: boolean, when: Date) =>
      h.prisma.swipeVote.create({
        data: { voterId: voter.id, photoId, ownerId: p.id, like, superLike, createdAt: when },
      });
    // Votes on several photos of one person: a love in the middle, the latest like after it.
    await vote(people.v1!, p1.id, true, false, at('03-01T10:00'));
    await vote(people.v1!, p2.id, true, true, at('03-02T10:00'));
    await vote(people.v1!, p3.id, true, false, at('03-03T10:00'));
    // No love: the date is the latest like.
    await vote(people.v2!, p1.id, true, false, at('03-04T10:00'));
    await vote(people.v2!, p2.id, true, false, at('03-05T10:00'));
    // Passes are not copied.
    await vote(people.v3!, p1.id, false, false, at('03-06T10:00'));
    // A like on a photo that is deleted afterwards goes with it (it cascaded).
    await vote(people.v4!, gone.id, true, false, at('03-07T10:00'));
    await h.prisma.swipePhoto.delete({ where: { id: gone.id } });
    // A like and then a report of the same photo.
    await vote(people.v7!, p1.id, true, false, at('03-08T10:00'));

    const report = (
      reporter: Person,
      data: {
        photoId?: string | null;
        about?: 'OTHER' | 'NOW';
        transcript?: Prisma.InputJsonValue;
        createdAt: Date;
      },
    ) =>
      h.prisma.swipeReport.create({
        data: {
          reporterId: reporter.id,
          reportedId: p.id,
          photoId: data.photoId ?? null,
          reason: 'SPAM',
          about: data.about ?? 'OTHER',
          transcript: data.transcript ?? [],
          createdAt: data.createdAt,
        },
      });
    // A photo report with no vote; two of them (the first date wins); one over a like.
    await report(people.v5!, { photoId: p1.id, createdAt: at('04-01T10:00') });
    await report(people.v6!, { photoId: p2.id, createdAt: at('04-02T10:00') });
    await report(people.v6!, { photoId: p3.id, createdAt: at('04-03T10:00') });
    await report(people.v7!, { photoId: p1.id, createdAt: at('04-04T10:00') });
    // A chat report (with a transcript) and a Now report are not about a photo.
    await report(people.v8!, {
      transcript: [{ from: 'reporter', text: 'hola', at: '2026-04-05T10:00:00Z' }],
      createdAt: at('04-05T10:00'),
    });
    await report(people.v9!, { about: 'NOW', createdAt: at('04-06T10:00') });
    // A photo report whose photo was deleted (no photo, no transcript) is still a photo report.
    const doomed = await h.photo(p.id);
    await report(people.v10!, { photoId: doomed.id, createdAt: at('04-07T10:00') });
    await h.prisma.swipePhoto.delete({ where: { id: doomed.id } });

    // Matches: with no votes behind them; with likes; with a report; and one that ended.
    const matched = async (a: Person, b: Person, when: Date) => {
      const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      return h.prisma.swipeMatch.create({ data: { userAId, userBId, createdAt: when } });
    };
    const m1 = await h.member('m1');
    const m2 = await h.member('m2');
    await matched(m1, m2, at('05-01T10:00'));
    const x = await h.member('x');
    const y = await h.member('y');
    const xPhoto = await h.photo(x.id);
    const yPhoto = await h.photo(y.id);
    await h.prisma.swipeVote.create({
      data: {
        voterId: x.id,
        photoId: yPhoto.id,
        ownerId: y.id,
        like: true,
        createdAt: at('05-02T10:00'),
      },
    });
    await h.prisma.swipeVote.create({
      data: {
        voterId: y.id,
        photoId: xPhoto.id,
        ownerId: x.id,
        like: true,
        createdAt: at('05-03T10:00'),
      },
    });
    await matched(x, y, at('05-04T10:00'));
    const u = await h.member('u');
    const w = await h.member('w');
    const wPhoto = await h.photo(w.id);
    await h.prisma.swipeReport.create({
      data: {
        reporterId: u.id,
        reportedId: w.id,
        photoId: wPhoto.id,
        reason: 'SPAM',
        createdAt: at('05-05T10:00'),
      },
    });
    await matched(u, w, at('05-06T10:00'));
    const e1 = await h.member('e1');
    const e2 = await h.member('e2');
    const e1Photo = await h.photo(e1.id);
    const e2Photo = await h.photo(e2.id);
    await h.prisma.swipeVote.create({
      data: {
        voterId: e1.id,
        photoId: e2Photo.id,
        ownerId: e2.id,
        like: true,
        createdAt: at('05-07T10:00'),
      },
    });
    await h.prisma.swipeVote.create({
      data: {
        voterId: e2.id,
        photoId: e1Photo.id,
        ownerId: e1.id,
        like: true,
        createdAt: at('05-08T10:00'),
      },
    });
    const ended = await matched(e1, e2, at('05-09T10:00'));
    await h.prisma.swipeMatch.delete({ where: { id: ended.id } });
    return { p, people, m1, m2, x, y, u, w, e1, e2 };
  }

  /** Runs the block (twice if asked) in a transaction that is rolled back, reading after each. */
  async function run(
    ids: string[],
    options: { times?: number; since?: Date; before?: () => Promise<unknown> } = {},
  ) {
    const snapshots: Awaited<ReturnType<typeof snapshot>>[] = [];
    try {
      await h.prisma.$transaction(async (tx) => {
        await tx.swipePersonVote.deleteMany({
          where: { OR: [{ voterId: { in: ids } }, { ownerId: { in: ids } }] },
        });
        for (let time = 0; time < (options.times ?? 1); time += 1) {
          for (const statement of statements(options.since)) await tx.$executeRawUnsafe(statement);
          snapshots.push(await snapshot(tx, ids));
        }
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    return snapshots;
  }

  const idsOf = (world: Awaited<ReturnType<typeof legacy>>) => [
    world.p.id,
    ...Object.values(world.people).map((person) => person.id),
    world.m1.id,
    world.m2.id,
    world.x.id,
    world.y.id,
    world.u.id,
    world.w.id,
    world.e1.id,
    world.e2.id,
  ];

  it('copies every kind of row as the design says, and a second run changes nothing', async () => {
    const world = await legacy();
    const [first, second] = await run(idsOf(world), { times: 2 });
    const find = (voter: Person, owner: Person) =>
      first!.find((row) => row.voterId === voter.id && row.ownerId === owner.id);
    const { p, people } = world;

    // Votes on several photos of one person: one row, a love, dated by the love.
    expect(find(people.v1!, p)).toMatchObject({
      like: true,
      superLike: true,
      returnsAt: null,
      reportedAt: null,
      matchedAt: null,
      synthetic: false,
      createdAt: at('03-02T10:00'),
    });
    // No love: the latest like.
    expect(find(people.v2!, p)).toMatchObject({
      like: true,
      superLike: false,
      synthetic: false,
      createdAt: at('03-05T10:00'),
    });
    // Passes are not copied; a deleted photo's like went with it.
    expect(find(people.v3!, p)).toBeUndefined();
    expect(find(people.v4!, p)).toBeUndefined();
    // A photo report with no vote: a row that counts as a vote but is none.
    expect(find(people.v5!, p)).toMatchObject({
      like: false,
      superLike: false,
      returnsAt: null,
      synthetic: true,
      reportedAt: at('04-01T10:00'),
      createdAt: at('04-01T10:00'),
    });
    // Two reports of the same person: the first date, one row.
    expect(find(people.v6!, p)).toMatchObject({ synthetic: true, reportedAt: at('04-02T10:00') });
    // A report over a like: the like's fields, the report's date.
    expect(find(people.v7!, p)).toMatchObject({
      like: true,
      synthetic: false,
      createdAt: at('03-08T10:00'),
      reportedAt: at('04-04T10:00'),
    });
    // A chat report and a Now report are not photo reports.
    expect(find(people.v8!, p)).toBeUndefined();
    expect(find(people.v9!, p)).toBeUndefined();
    // A report whose photo was deleted is still one.
    expect(find(people.v10!, p)).toMatchObject({ synthetic: true, reportedAt: at('04-07T10:00') });

    // A match with no votes: both directions, made for it.
    for (const [from, to] of [
      [world.m1, world.m2],
      [world.m2, world.m1],
    ] as const) {
      expect(find(from, to)).toMatchObject({
        like: false,
        synthetic: true,
        reportedAt: null,
        matchedAt: at('05-01T10:00'),
      });
    }
    // A match with likes: the likes stay real, `matchedAt` is added.
    expect(find(world.x, world.y)).toMatchObject({
      like: true,
      synthetic: false,
      matchedAt: at('05-04T10:00'),
      createdAt: at('05-02T10:00'),
    });
    expect(find(world.y, world.x)).toMatchObject({
      like: true,
      synthetic: false,
      matchedAt: at('05-04T10:00'),
    });
    // A match with a report: both marks.
    expect(find(world.u, world.w)).toMatchObject({
      synthetic: true,
      reportedAt: at('05-05T10:00'),
      matchedAt: at('05-06T10:00'),
    });
    expect(find(world.w, world.u)).toMatchObject({
      synthetic: true,
      reportedAt: null,
      matchedAt: at('05-06T10:00'),
    });
    // An ended match leaves the likes, so it cannot be made again by a vote.
    expect(find(world.e1, world.e2)).toMatchObject({ like: true, matchedAt: null });
    expect(find(world.e2, world.e1)).toMatchObject({ like: true, matchedAt: null });

    // The second run of the whole block: the same rows, field by field.
    expect(second).toEqual(first);
    expect(first!.length).toBe(14);
  });

  it('a second run leaves what the new release did since: edits stay, and "since" keeps old rows from coming back', async () => {
    const world = await legacy();
    const ids = idsOf(world);
    const { p, people } = world;
    let afterEdits: Awaited<ReturnType<typeof snapshot>> = [];
    try {
      await h.prisma.$transaction(async (tx) => {
        await tx.swipePersonVote.deleteMany({
          where: { OR: [{ voterId: { in: ids } }, { ownerId: { in: ids } }] },
        });
        for (const statement of statements()) await tx.$executeRawUnsafe(statement);
        // What the new release did meanwhile: v2 changed (a pass came back and was liked again),
        // v1 took the vote back (undo), a report of v5 turned into nothing else.
        await tx.swipePersonVote.update({
          where: { voterId_ownerId: { voterId: people.v2!.id, ownerId: p.id } },
          data: { superLike: true, createdAt: at('09-01T10:00') },
        });
        await tx.swipePersonVote.delete({
          where: { voterId_ownerId: { voterId: people.v1!.id, ownerId: p.id } },
        });
        const before = await snapshot(tx, ids);
        // The owner's repeat after a rollback and a new deploy, limited to what came after.
        for (const statement of statements(at('08-01T00:00')))
          await tx.$executeRawUnsafe(statement);
        afterEdits = await snapshot(tx, ids);
        expect(afterEdits).toEqual(before);
        // Without the date, the same statements would bring v1's like back, and still not touch v2.
        for (const statement of statements()) await tx.$executeRawUnsafe(statement);
        const all = await snapshot(tx, ids);
        expect(all.find((row) => row.voterId === people.v1!.id)).toBeDefined();
        expect(
          all.find((row) => row.voterId === people.v2!.id && row.ownerId === p.id),
        ).toMatchObject({ superLike: true, createdAt: at('09-01T10:00') });
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    expect(afterEdits.length).toBeGreaterThan(0);
  });

  it('a repeat keeps the first date of a report and of a match', async () => {
    const world = await legacy();
    const ids = idsOf(world);
    let kept: Awaited<ReturnType<typeof snapshot>> = [];
    try {
      await h.prisma.$transaction(async (tx) => {
        await tx.swipePersonVote.deleteMany({
          where: { OR: [{ voterId: { in: ids } }, { ownerId: { in: ids } }] },
        });
        for (const statement of statements()) await tx.$executeRawUnsafe(statement);
        // After a rollback the old release took another report of the same person and made the
        // match of m1 and m2 again, later than the dates already copied.
        await tx.swipeReport.create({
          data: {
            reporterId: world.people.v5!.id,
            reportedId: world.p.id,
            photoId: null,
            reason: 'SPAM',
            createdAt: at('09-01T10:00'),
          },
        });
        await tx.swipeMatch.deleteMany({
          where: { OR: [{ userAId: world.m1.id }, { userBId: world.m1.id }] },
        });
        const [userAId, userBId] =
          world.m1.id < world.m2.id ? [world.m1.id, world.m2.id] : [world.m2.id, world.m1.id];
        await tx.swipeMatch.create({ data: { userAId, userBId, createdAt: at('09-02T10:00') } });
        for (const statement of statements(at('08-01T00:00')))
          await tx.$executeRawUnsafe(statement);
        kept = await snapshot(tx, ids);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    const find = (voter: Person, owner: Person) =>
      kept.find((row) => row.voterId === voter.id && row.ownerId === owner.id);
    expect(find(world.people.v5!, world.p)?.reportedAt).toEqual(at('04-01T10:00'));
    expect(find(world.m1, world.m2)?.matchedAt).toEqual(at('05-01T10:00'));
    expect(find(world.m2, world.m1)?.matchedAt).toEqual(at('05-01T10:00'));
  });

  it('a like given in the old release after a rollback wins over an older pass, never over a newer one', async () => {
    const world = await legacy();
    const ids = idsOf(world);
    const { p, people } = world;
    let rows: Awaited<ReturnType<typeof snapshot>> = [];
    try {
      await h.prisma.$transaction(async (tx) => {
        await tx.swipePersonVote.deleteMany({
          where: { OR: [{ voterId: { in: ids } }, { ownerId: { in: ids } }] },
        });
        // Passes of the new release: v3's before the like of the old one, v2's after it.
        for (const [voter, when] of [
          [people.v3!, '08-02T10:00'],
          [people.v2!, '09-20T10:00'],
        ] as const) {
          await tx.swipePersonVote.create({
            data: {
              voterId: voter.id,
              ownerId: p.id,
              like: false,
              createdAt: at(when),
              returnsAt: at('12-01T10:00'),
            },
          });
          await tx.swipeVote.updateMany({
            where: { voterId: voter.id, ownerId: p.id },
            data: { like: true, createdAt: at('09-10T10:00') },
          });
        }
        for (const statement of statements(at('08-01T00:00')))
          await tx.$executeRawUnsafe(statement);
        rows = await snapshot(tx, ids);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    const of = (voter: Person) =>
      rows.find((row) => row.voterId === voter.id && row.ownerId === p.id);
    expect(of(people.v3!)).toMatchObject({
      like: true,
      returnsAt: null,
      createdAt: at('09-10T10:00'),
    });
    expect(of(people.v2!)).toMatchObject({
      like: false,
      returnsAt: at('12-01T10:00'),
      createdAt: at('09-20T10:00'),
    });
  });

  it('with a date, only what was made since is copied', async () => {
    const world = await legacy();
    const [rows] = await run(idsOf(world), { since: at('04-15T00:00') });
    const keys = rows!.map((row) => `${row.voterId}>${row.ownerId}`);
    // Votes of March and reports of early April are older; the matches of May are newer.
    expect(keys).not.toContain(`${world.people.v1!.id}>${world.p.id}`);
    expect(keys).not.toContain(`${world.people.v5!.id}>${world.p.id}`);
    expect(keys).toContain(`${world.m1.id}>${world.m2.id}`);
    expect(keys).toContain(`${world.m2.id}>${world.m1.id}`);
    // The likes of x and y were in May too (the 2nd and 3rd), their match is of the 4th.
    expect(keys).toContain(`${world.x.id}>${world.y.id}`);
  });

  it('keeps the statements the design lists: three, in this order, grouped by the pair', () => {
    const all = statements();
    expect(all).toHaveLength(3);
    expect(all[0]).toContain('FROM "swipe_reports"');
    expect(all[1]).toContain('FROM "swipe_votes"');
    expect(all[2]).toContain('FROM "swipe_matches"');
    for (const statement of all) expect(statement).toContain('GROUP BY');
    for (const statement of all)
      expect(statement).toContain('ON CONFLICT ("voter_id", "owner_id")');
  });
});
