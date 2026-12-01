import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootHidden, type Hidden } from './hidden-harness.js';

/**
 * The backfill of the migration `swipe_hidden_stays` (its `backfill:begin` .. `backfill:end` block,
 * the real text) against real rows, inside a transaction that is rolled back: a photo that is HIDDEN
 * with no open report and no open removal request about it is held by the team from then on, so
 * nothing reappears by itself; one a case still holds is left to its case.
 */
const migration = readFileSync(
  join(
    import.meta.dirname,
    '..',
    'prisma',
    'migrations',
    '20261201150000_swipe_hidden_stays',
    'migration.sql',
  ),
  'utf8',
);
const backfill = migration
  .slice(
    migration.indexOf('-- backfill:begin') + '-- backfill:begin'.length,
    migration.indexOf('-- backfill:end'),
  )
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

class Rollback extends Error {}

describe('Swipe: the migration of what is hidden stays hidden (e2e)', () => {
  let h: Hidden;

  beforeAll(async () => {
    h = await bootHidden();
  });

  afterAll(async () => {
    await h.close();
  });

  it('holds a hidden photo no case holds, and leaves the others alone', async () => {
    const owner = await h.member('mg');
    const reporter = await h.member('mgr');
    const row = async (status: 'HIDDEN' | 'LIVE' | 'PENDING' | 'REJECTED') =>
      h.mk(owner.id, { status, file: false });
    const bare = await row('HIDDEN');
    const withReport = await row('HIDDEN');
    const withRequest = await row('HIDDEN');
    const closedOnly = await row('HIDDEN');
    const bothClosedAndOpen = await row('HIDDEN');
    const live = await row('LIVE');
    const pending = await row('PENDING');
    const rejected = await row('REJECTED');
    const report = (photoId: string, status: 'OPEN' | 'DISMISSED') =>
      h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId, reason: 'SPAM', status },
      });
    await report(withReport.id, 'OPEN');
    await h.prisma.swipeTakedown.create({
      data: {
        email: 'x@example.com',
        photoId: withRequest.id,
        reason: 'OTHER',
        details: 'a removal request',
      },
    });
    await report(closedOnly.id, 'DISMISSED');
    await report(bothClosedAndOpen.id, 'DISMISSED');
    await report(bothClosedAndOpen.id, 'OPEN');

    const held = async () => {
      const ids = [
        bare,
        withReport,
        withRequest,
        closedOnly,
        bothClosedAndOpen,
        live,
        pending,
        rejected,
      ];
      return Object.fromEntries(
        (await h.prisma.swipePhoto.findMany({ where: { id: { in: ids.map((p) => p.id) } } })).map(
          (photo) => [photo.id, photo.hiddenByTeam],
        ),
      );
    };
    const run = async () => {
      let seen: Record<string, boolean> = {};
      await h.prisma
        .$transaction(async (tx) => {
          // Twice: the second run changes nothing (the statement is not a toggle).
          await tx.$executeRawUnsafe(backfill);
          await tx.$executeRawUnsafe(backfill);
          seen = Object.fromEntries(
            (await tx.swipePhoto.findMany({ where: { ownerId: owner.id } })).map((photo) => [
              photo.id,
              photo.hiddenByTeam,
            ]),
          );
          throw new Rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Rollback)) throw error;
        });
      return seen;
    };

    expect(Object.values(await held()).every((value) => value === false)).toBe(true);
    const after = await run();
    expect(after[bare.id]).toBe(true);
    expect(after[closedOnly.id]).toBe(true);
    expect(after[withReport.id]).toBe(false);
    expect(after[withRequest.id]).toBe(false);
    expect(after[bothClosedAndOpen.id]).toBe(false);
    expect(after[live.id]).toBe(false);
    expect(after[pending.id]).toBe(false);
    expect(after[rejected.id]).toBe(false);
    // Rolled back: the rows of this test are as they were.
    expect(Object.values(await held()).every((value) => value === false)).toBe(true);
  });
});
