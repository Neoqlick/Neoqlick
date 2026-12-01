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
/** The real text between the two markers, comments removed. */
const block = (name: string) =>
  migration
    .slice(
      migration.indexOf(`-- ${name}:begin`) + `-- ${name}:begin`.length,
      migration.indexOf(`-- ${name}:end`),
    )
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
const backfill = block('backfill');
const hide = block('hide');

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
    // LIVE photos with a case the previous publish did not look at.
    const liveMinor = await row('LIVE');
    const liveNonConsensual = await row('LIVE');
    const liveRequest = await row('LIVE');
    const liveSpam = await row('LIVE');
    const liveStolen = await row('LIVE');
    const liveClosed = await row('LIVE');
    const pendingMinor = await row('PENDING');
    const caseOf = (
      photoId: string,
      reason: 'MINOR' | 'NON_CONSENSUAL' | 'SPAM' | 'STOLEN',
      status: 'OPEN' | 'DISMISSED',
    ) =>
      h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId, reason, status },
      });
    await caseOf(liveMinor.id, 'MINOR', 'OPEN');
    await caseOf(liveNonConsensual.id, 'NON_CONSENSUAL', 'OPEN');
    await caseOf(liveSpam.id, 'SPAM', 'OPEN');
    await caseOf(liveStolen.id, 'STOLEN', 'OPEN');
    await caseOf(liveClosed.id, 'MINOR', 'DISMISSED');
    await caseOf(pendingMinor.id, 'MINOR', 'OPEN');
    await h.prisma.swipeTakedown.create({
      data: {
        email: 'y@example.com',
        photoId: liveRequest.id,
        reason: 'OTHER',
        details: 'a removal request',
      },
    });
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

    const everyone = [
      bare,
      withReport,
      withRequest,
      closedOnly,
      bothClosedAndOpen,
      live,
      pending,
      rejected,
      liveMinor,
      liveNonConsensual,
      liveRequest,
      liveSpam,
      liveStolen,
      liveClosed,
      pendingMinor,
    ];
    const held = async () =>
      Object.fromEntries(
        (
          await h.prisma.swipePhoto.findMany({ where: { id: { in: everyone.map((p) => p.id) } } })
        ).map((photo) => [photo.id, [photo.status, photo.hiddenByTeam]]),
      );
    const migrate = async () => {
      let seen: Record<string, [string, boolean]> = {};
      await h.prisma
        .$transaction(async (tx) => {
          // Twice: the second run changes nothing (the statement is not a toggle).
          for (let run = 0; run < 2; run += 1) {
            await tx.$executeRawUnsafe(backfill);
            await tx.$executeRawUnsafe(hide);
          }
          seen = Object.fromEntries(
            (await tx.swipePhoto.findMany({ where: { ownerId: owner.id } })).map((photo) => [
              photo.id,
              [photo.status, photo.hiddenByTeam],
            ]),
          );
          throw new Rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Rollback)) throw error;
        });
      return seen;
    };

    const before = await held();
    const after = await migrate();
    // Hidden with no case: held by the team. Held by a case: left to it.
    expect(after[bare.id]).toEqual(['HIDDEN', true]);
    expect(after[closedOnly.id]).toEqual(['HIDDEN', true]);
    for (const photo of [withReport, withRequest, bothClosedAndOpen]) {
      expect(after[photo.id]).toEqual(['HIDDEN', false]);
    }
    // LIVE with a case of MINOR, NON_CONSENSUAL or a request: hidden again, by the case.
    for (const photo of [liveMinor, liveNonConsensual, liveRequest]) {
      expect(after[photo.id]).toEqual(['HIDDEN', false]);
    }
    // Not those: a case that never hid, a closed one, a photo that was not LIVE.
    for (const photo of [liveSpam, liveStolen, liveClosed, live]) {
      expect(after[photo.id]).toEqual(['LIVE', false]);
    }
    expect(after[pending.id]).toEqual(['PENDING', false]);
    expect(after[pendingMinor.id]).toEqual(['PENDING', false]);
    expect(after[rejected.id]).toEqual(['REJECTED', false]);
    // Rolled back: the rows of this test are as they were.
    expect(await held()).toEqual(before);
  });
});
