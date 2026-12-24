import { describe, expect, it, vi } from 'vitest';
import { hasCommentId, SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveSfuRepository } from './swipe-live-sfu.repository.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const STREAM = '11111111-1111-4111-8111-111111111111';

function moderatorDb() {
  const attendance = {
    findUnique: vi.fn(async () => ({ identity: 'v_a' })),
    update: vi.fn(async () => ({})),
    findMany: vi.fn(async () => [{ userId: 'a' }]),
    updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
  };
  return {
    attendance,
    repository: new SwipeLiveSfuRepository({ swipeLiveAttendance: attendance } as never),
  };
}

describe('the rows of a moderator', () => {
  it('M-DB1 the naming is one conditional write: not removed, Live on air', async () => {
    const { attendance, repository } = moderatorDb();
    expect(await repository.nameModerator(STREAM, 'a', NOW)).toBe(true);
    expect(attendance.updateMany).toHaveBeenCalledWith({
      where: { streamId: STREAM, userId: 'a', kickedAt: null, stream: { status: 'LIVE' } },
      data: { moderatorAt: NOW },
    });
    attendance.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await repository.nameModerator(STREAM, 'a', NOW)).toBe(false);
  });

  it('M-DB2 a removal clears the role in the same write that sets the removal', async () => {
    const { attendance, repository } = moderatorDb();
    await repository.kick(STREAM, 'a', NOW);
    expect(attendance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { kickedAt: NOW, connected: false, moderatorAt: null } }),
    );
  });

  it('M-DB3 the moderators of a room are the named ones who were not removed', async () => {
    const { attendance, repository } = moderatorDb();
    expect(await repository.moderatorsOf(STREAM)).toEqual(['a']);
    expect(attendance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { streamId: STREAM, moderatorAt: { not: null }, kickedAt: null },
      }),
    );
  });

  it('M-DB4 unnaming, a block with the host and a lost standing only clear the role', async () => {
    const { attendance, repository } = moderatorDb();
    await repository.unnameModerator(STREAM, 'a');
    await repository.clearModeratorsWithHost('host', 'a');
    await repository.clearModeratorsOfUser('a');
    expect(attendance.updateMany.mock.calls.map((call) => call[0])).toEqual([
      {
        where: { streamId: STREAM, userId: 'a', moderatorAt: { not: null } },
        data: { moderatorAt: null },
      },
      {
        where: { userId: 'a', moderatorAt: { not: null }, stream: { hostId: 'host' } },
        data: { moderatorAt: null },
      },
      { where: { userId: 'a', moderatorAt: { not: null } }, data: { moderatorAt: null } },
    ]);
  });
});

function reportDb(over: { authorAccount?: boolean } = {}) {
  const created: Record<string, unknown>[] = [];
  const tx = {
    $executeRaw: vi.fn(async () => 1),
    // lockAccounts: the rows that exist, by how many ids were asked.
    $queryRaw: vi.fn(async (_strings: unknown, ...ids: unknown[]) => {
      if (ids.length === 2 && over.authorAccount === false && ids[1] === 'author')
        return [{ id: 'x' }];
      return ids.length === 2 ? [{ id: 'a' }, { id: 'b' }] : [{ one: 1 }];
    }),
    swipeLiveStream: {
      findUnique: vi.fn(async () => ({
        id: STREAM,
        hostId: 'host',
        title: 't',
        audience: 'DECK',
        status: 'LIVE',
        startedAt: NOW,
        reviewedAt: null,
        host: { swipeProfile: { nickname: 'Host' } },
      })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    swipeReport: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'report-1', ...data };
      }),
    },
    swipeLiveGuest: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    swipeProfile: { findUnique: vi.fn(async () => ({ nickname: 'Ana' })) },
  };
  const prisma = {
    swipeLiveStream: { findUnique: vi.fn(async () => ({ hostId: 'host' })) },
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(tx)),
  };
  return { tx, created, repository: new SwipeLiveRepository(prisma as never) };
}

const input = {
  reporterId: 'mod',
  streamId: STREAM,
  reason: 'OTHER' as const,
  details: null,
  transcript: [{ id: 'c1', from: 'Ana', text: 'hi', at: 'x' }],
  mayEnd: false,
};

const dismissedRow = (snapshot: Record<string, unknown>) => ({
  reporterId: 'mod',
  reason: 'OTHER',
  liveSnapshot: { streamId: STREAM, ...snapshot },
});
const runWith = async (rows: unknown[]) => {
  const db = reportDb();
  db.tx.swipeReport.findMany.mockResolvedValue(rows as never);
  db.tx.swipeLiveStream.updateMany.mockResolvedValue({ count: 1 });
  const result = await db.repository.reportLiveStream(
    { ...input, reason: 'NON_CONSENSUAL', mayEnd: true },
    NOW,
  );
  return result?.ended;
};

describe('the report of a comment, in the repository', () => {
  it('R-DB1 the report is about the comment author, with the line named in its snapshot', async () => {
    const db = reportDb();
    const result = await db.repository.reportLiveStream(
      { ...input, comment: { id: 'c1', authorId: 'author' } },
      NOW,
    );
    expect(result).toMatchObject({
      hostId: 'host',
      reportedId: 'author',
      reportedNickname: 'Ana',
      ended: false,
    });
    expect(db.created[0]).toMatchObject({
      reporterId: 'mod',
      reportedId: 'author',
      about: 'LIVE',
      liveSnapshot: expect.objectContaining({
        streamId: STREAM,
        commentId: 'c1',
        hostNickname: 'Host',
        transcript: input.transcript,
        guests: [],
      }),
    });
  });

  it('R-DB2 a report of a comment never ends the Live, whatever mayEnd says, and reads no history', async () => {
    const db = reportDb();
    await db.repository.reportLiveStream(
      { ...input, reason: 'MINOR', mayEnd: true, comment: { id: 'c1', authorId: 'author' } },
      NOW,
    );
    expect(db.tx.swipeReport.findMany).not.toHaveBeenCalled();
    expect(db.tx.swipeLiveStream.updateMany).not.toHaveBeenCalled();
    expect(db.created[0]?.liveSnapshot).toMatchObject({ endedLive: false });
  });

  it('R-DB3 the host as the author is reported as the host, with their nickname', async () => {
    const db = reportDb();
    const result = await db.repository.reportLiveStream(
      { ...input, comment: { id: 'c1', authorId: 'host' } },
      NOW,
    );
    expect(result).toMatchObject({ reportedId: 'host', reportedNickname: 'Host' });
    expect(db.tx.swipeProfile.findUnique).not.toHaveBeenCalled();
  });

  it('R-DB4 an author whose account is gone is the 404: nothing is written', async () => {
    const db = reportDb({ authorAccount: false });
    const result = await db.repository.reportLiveStream(
      { ...input, comment: { id: 'c1', authorId: 'author' } },
      NOW,
    );
    expect(result).toBeNull();
    expect(db.created).toEqual([]);
  });

  it('R-DB5 a report of the Live has no comment in its snapshot and is about the host', async () => {
    const db = reportDb();
    await db.repository.reportLiveStream(input, NOW);
    expect(db.created[0]).toMatchObject({ reportedId: 'host' });
    expect(db.created[0]?.liveSnapshot).not.toHaveProperty('commentId');
  });

  it('R-DB5b a dismissed report of a comment is left out of the history of the Live', async () => {
    // The reporter's dismissed report of the Live says no; one of a comment says nothing.
    expect(await runWith([dismissedRow({})])).toBe(false);
    expect(await runWith([dismissedRow({ commentId: 'c9' })])).toBe(true);
    expect(await runWith([])).toBe(true);
  });

  it('R-DB6 a stored snapshot with a commentId is a report of a comment, and any other is not', () => {
    expect(hasCommentId({ streamId: STREAM, commentId: 'c1' })).toBe(true);
    expect(hasCommentId({ streamId: STREAM })).toBe(false);
    expect(hasCommentId(null)).toBe(false);
    expect(hasCommentId('text')).toBe(false);
  });
});
