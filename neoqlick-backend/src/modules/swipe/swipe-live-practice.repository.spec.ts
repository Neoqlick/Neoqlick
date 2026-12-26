import { describe, expect, it } from 'vitest';
import { SwipeLiveRepository } from './swipe-live.repository.js';

/**
 * The writes of a practice Live, in the order they are made: the start under the lock of the host's
 * profile, `go`, the end that decides under the row's lock, and the cap. The database is a log: every
 * statement and every query is written down in order, with what it answered.
 */

const NOW = new Date('2026-12-25T12:00:00Z');
const ID = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const HOST = 'host-1';

interface Row {
  id: string;
  hostId: string;
  title: string;
  status: string;
  sfuPhase: string | null;
  sfuPhaseAt: Date | null;
}

function database(
  options: {
    lives?: number;
    held?: number;
    row?: Row | null;
    deletedPractice?: string | null;
    updated?: number;
    /** The statements of the summary that fail, by what they write. */
    failing?: ReadonlySet<string>;
  } = {},
) {
  const log: string[] = [];
  const written: Record<string, unknown>[] = [];
  const conditions: Record<string, unknown>[] = [];
  const tx = {
    // The summary's own statements, each under a savepoint: what they do is logged, and one can fail.
    $executeRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      const name = sql.startsWith('SAVEPOINT')
        ? 'savepoint'
        : sql.startsWith('RELEASE')
          ? 'release'
          : sql.startsWith('ROLLBACK')
            ? 'rollback'
            : sql.includes('swipe_live_recordings') || sql.includes('SET recording')
              ? 'recording'
              : sql.includes('watchers')
                ? 'tally'
                : 'counts';
      log.push(name);
      if (options.failing?.has(name)) throw new Error('summary write failed');
      return 1;
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      if (sql.startsWith('SELECT 1 FROM users')) log.push('lock user');
      else if (sql.startsWith('SELECT 1 FROM swipe_profiles')) log.push('lock profile');
      else if (sql.startsWith('SELECT 1 FROM swipe_live_streams')) log.push('lock stream');
      else if (sql.startsWith('DELETE FROM swipe_live_streams')) {
        log.push('delete practice');
        return options.deletedPractice ? [{ id: options.deletedPractice }] : [];
      } else log.push(`raw ${sql}`);
      return [];
    },
    swipeLiveStream: {
      count: async (args: { where: Record<string, unknown> }) => {
        log.push(`count ${JSON.stringify(args.where)}`);
        return options.lives ?? 0;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push('create');
        written.push(data);
        return { ...data };
      },
      findUnique: async () => {
        log.push('read row');
        return options.row ?? null;
      },
      findFirst: async () => {
        log.push('read row');
        return options.row ?? null;
      },
      updateMany: async ({
        data,
        where,
      }: {
        data: Record<string, unknown>;
        where: Record<string, unknown>;
      }) => {
        log.push('updateMany');
        written.push(data);
        conditions.push(where);
        return { count: options.updated ?? 1 };
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        log.push('update');
        written.push(data);
        return {};
      },
      delete: async () => {
        log.push('delete row');
        return {};
      },
    },
    swipeReport: {
      count: async () => {
        log.push('held');
        return options.held ?? 0;
      },
    },
    swipeLiveGuest: {
      findMany: async () => [],
      updateMany: async () => {
        log.push('close guests');
        return { count: 0 };
      },
    },
  };
  const prisma = {
    $transaction: async (run: (inner: unknown) => unknown) => run(tx),
    $queryRaw: tx.$queryRaw,
  };
  return { log, written, conditions, repository: new SwipeLiveRepository(prisma as never) };
}

const input = { hostId: HOST, title: '', audience: 'DECK' as const, sfu: true };

describe('createStream: the order of the start, practice or real', () => {
  it('counts the Lives on air, checks the held case, deletes the open practice, makes the row', async () => {
    const t = database({ deletedPractice: OLD });
    const result = await t.repository.createStream({ ...input, practice: true }, NOW);
    expect(t.log.map((line) => (line.startsWith('count ') ? 'count' : line))).toEqual([
      'lock user',
      'lock profile',
      'count',
      'held',
      'delete practice',
      'create',
    ]);
    expect(result).toMatchObject({ replaced: OLD, stream: { status: 'PRACTICE' } });
    expect(t.written[0]).toMatchObject({ status: 'PRACTICE', sfuRoom: expect.any(String) });
  });

  it('a real start makes a LIVE row and also deletes the practice it replaces', async () => {
    const t = database({ deletedPractice: OLD });
    const result = await t.repository.createStream({ ...input }, NOW);
    expect(result).toMatchObject({ replaced: OLD, stream: { status: 'LIVE' } });
    expect(t.log).toContain('delete practice');
  });

  it('a start with no practice open replaces nothing', async () => {
    const t = database();
    expect(await t.repository.createStream({ ...input, practice: true }, NOW)).toMatchObject({
      replaced: null,
    });
  });

  it('a Live on air is LIVE_ACTIVE and deletes nothing: also for a practice that asks to start', async () => {
    for (const practice of [false, true]) {
      const t = database({ lives: 1, deletedPractice: OLD });
      expect(await t.repository.createStream({ ...input, practice }, NOW)).toEqual({
        active: true,
      });
      expect(t.log).not.toContain('delete practice');
      expect(t.log).not.toContain('create');
    }
  });

  it('the held case refuses and deletes nothing (a refused start leaves the practice alone)', async () => {
    for (const practice of [false, true]) {
      const t = database({ held: 1, deletedPractice: OLD });
      expect(await t.repository.createStream({ ...input, practice }, NOW)).toEqual({ held: true });
      expect(t.log).not.toContain('delete practice');
      expect(t.log).not.toContain('create');
    }
  });

  it("the count is of the Lives on air only: a practice is never the host's active Live", async () => {
    const t = database();
    await t.repository.createStream({ ...input, practice: true }, NOW);
    const counted = t.log.find((line) => line.startsWith('count '))!;
    expect(JSON.parse(counted.slice(6))).toEqual({ hostId: HOST, status: 'LIVE' });
  });
});

describe('goLive: the practice becomes the Live in one transaction', () => {
  const practice: Row = {
    id: ID,
    hostId: HOST,
    title: 't',
    status: 'PRACTICE',
    sfuPhase: 'ON_AIR',
    sfuPhaseAt: NOW,
  };

  it('locks as createStream does, checks the held case, then one write conditional on the practice', async () => {
    const t = database({ row: practice });
    const result = await t.repository.goLive(ID, HOST, NOW);
    expect(result).toMatchObject({ already: false });
    expect(t.log.slice(0, 5)).toEqual([
      'lock user',
      'lock profile',
      'read row',
      'held',
      'updateMany',
    ]);
    // Conditional on the practice and on the host: an end or the cap that won the row leaves nothing.
    expect(t.conditions).toEqual([{ id: ID, hostId: HOST, status: 'PRACTICE' }]);
    expect(t.written[0]).toEqual({
      status: 'LIVE',
      startedAt: NOW,
      viewerCount: 0,
      peakViewers: 0,
    });
  });

  it('nothing of the host, or not there: null and nothing is written', async () => {
    const t = database({ row: null });
    expect(await t.repository.goLive(ID, HOST, NOW)).toBeNull();
    expect(t.log).not.toContain('updateMany');
  });

  it('a Live that is theirs on air already is answered as it is, with nothing written (twice)', async () => {
    const t = database({ row: { ...practice, status: 'LIVE' } });
    expect(await t.repository.goLive(ID, HOST, NOW)).toMatchObject({ already: true });
    expect(await t.repository.goLive(ID, HOST, NOW)).toMatchObject({ already: true });
    expect(t.log).not.toContain('updateMany');
    expect(t.log).not.toContain('held');
  });

  it('an ended Live is a 404, not a second life', async () => {
    const t = database({ row: { ...practice, status: 'ENDED' } });
    expect(await t.repository.goLive(ID, HOST, NOW)).toBeNull();
    expect(t.log).not.toContain('updateMany');
  });

  it('the held case after a non-consensual end refuses and writes nothing', async () => {
    const t = database({ row: practice, held: 1 });
    expect(await t.repository.goLive(ID, HOST, NOW)).toEqual({ held: true });
    expect(t.log).not.toContain('updateMany');
  });

  it('an end or the cap that won the row meanwhile leaves nothing to write: null', async () => {
    const t = database({ row: practice, updated: 0 });
    expect(await t.repository.goLive(ID, HOST, NOW)).toBeNull();
  });
});

describe("endLive: decided under the row's lock, never read again", () => {
  const row = (over: Partial<Row>): Row => ({
    id: ID,
    hostId: HOST,
    title: 'hello',
    status: 'LIVE',
    sfuPhase: 'ON_AIR',
    sfuPhaseAt: NOW,
    ...over,
  });
  const write = { status: 'ENDED' as const, now: NOW };

  it('a practice is deleted, with no guest to close, and says so', async () => {
    const t = database({ row: row({ status: 'PRACTICE' }) });
    expect(await t.repository.endLive(ID, write)).toEqual({
      id: ID,
      hostId: HOST,
      title: 'hello',
      practice: true,
      counted: true,
    });
    expect(t.log).toEqual(['lock stream', 'read row', 'delete row']);
  });

  it('a Live on air is written ENDED and its guests close', async () => {
    const t = database({ row: row({}) });
    expect(await t.repository.endLive(ID, { ...write, endReason: 'x' })).toEqual({
      id: ID,
      hostId: HOST,
      title: 'hello',
      practice: false,
      counted: true,
    });
    expect(t.log).toEqual([
      'lock stream',
      'read row',
      'update',
      'close guests',
      'savepoint',
      'recording',
      'recording',
      'release',
      'savepoint',
      'tally',
      'release',
    ]);
    expect(t.written[0]).toMatchObject({ status: 'ENDED', endedAt: NOW, viewerCount: 0 });
  });

  it('the team ends a Live as ENDED_BY_TEAM and a practice goes whatever the status asked', async () => {
    const live = database({ row: row({}) });
    await live.repository.endLive(ID, { status: 'ENDED_BY_TEAM', now: NOW });
    expect(live.written[0]).toMatchObject({ status: 'ENDED_BY_TEAM' });
    const practice = database({ row: row({ status: 'PRACTICE' }) });
    await practice.repository.endLive(ID, { status: 'ENDED_BY_TEAM', now: NOW });
    expect(practice.log).toContain('delete row');
    expect(practice.written).toEqual([]);
  });

  it('writes the tally and the counters after the status, in the same transaction, and only the counters that exist', async () => {
    const t = database({ row: row({}) });
    await t.repository.endLive(ID, { ...write, counts: { hearts: 4, comments: 0 } });
    expect(t.log.slice(2)).toEqual([
      'update',
      'close guests',
      'savepoint',
      'recording',
      'recording',
      'release',
      'savepoint',
      'tally',
      'release',
      'savepoint',
      'counts',
      'release',
    ]);
  });

  it('a recording that cannot be closed leaves the Live ended and the tally written', async () => {
    const t = database({ row: row({}), failing: new Set(['recording']) });
    const ended = await t.repository.endLive(ID, { ...write, counts: { hearts: 4, comments: 1 } });
    expect(ended).toMatchObject({ id: ID, practice: false, counted: true });
    expect(t.log).toContain('rollback');
    expect(t.log).toContain('tally');
  });

  it('a tally that fails leaves the Live ended and says the counters were not kept', async () => {
    for (const failing of [new Set(['tally']), new Set(['counts'])]) {
      const t = database({ row: row({}), failing });
      const ended = await t.repository.endLive(ID, {
        ...write,
        counts: { hearts: 4, comments: 1 },
      });
      expect(ended).toMatchObject({ id: ID, practice: false });
      expect(t.log).toContain('update');
      expect(t.log).toContain('rollback');
      // The tally's own failure does not stop the counters from being tried, and the other way round.
      expect(t.log.filter((entry) => entry === 'savepoint')).toHaveLength(3);
    }
    const lost = database({ row: row({}), failing: new Set(['counts']) });
    expect(
      await lost.repository.endLive(ID, { ...write, counts: { hearts: 4, comments: 1 } }),
    ).toMatchObject({ counted: false });
    const kept = database({ row: row({}), failing: new Set(['tally']) });
    expect(
      await kept.repository.endLive(ID, { ...write, counts: { hearts: 4, comments: 1 } }),
    ).toMatchObject({ counted: true });
  });

  it('a practice writes no tally: its row is gone', async () => {
    const t = database({ row: row({ status: 'PRACTICE' }) });
    await t.repository.endLive(ID, { ...write, counts: { hearts: 4, comments: 1 } });
    expect(t.log).not.toContain('savepoint');
  });

  it("only the host's own: another account's end touches nothing, practice or not", async () => {
    for (const status of ['LIVE', 'PRACTICE']) {
      const t = database({ row: row({ status }) });
      expect(await t.repository.endLive(ID, { ...write, hostId: 'somebody-else' })).toBeNull();
      expect(t.log).toEqual(['lock stream', 'read row']);
    }
  });

  it('an ended Live and a row that is gone are nothing to end', async () => {
    expect(
      await database({ row: row({ status: 'ENDED' }) }).repository.endLive(ID, write),
    ).toBeNull();
    expect(await database({ row: null }).repository.endLive(ID, write)).toBeNull();
  });

  it("the clock's phase guard holds for a practice too: a host who published meanwhile keeps it", async () => {
    const before = new Date(NOW.getTime() - 60_000);
    const guard = { phase: 'STARTING' as const, before };
    // In the same phase for long enough: it goes.
    const old = database({
      row: row({
        status: 'PRACTICE',
        sfuPhase: 'STARTING',
        sfuPhaseAt: new Date(before.getTime() - 1),
      }),
    });
    expect(await old.repository.endLive(ID, { ...write, sfuGuard: guard })).toMatchObject({
      practice: true,
    });
    // Another phase, or the same one for too short a time: it stays.
    for (const over of [
      { sfuPhase: 'ON_AIR', sfuPhaseAt: new Date(before.getTime() - 1) },
      { sfuPhase: 'STARTING', sfuPhaseAt: NOW },
    ]) {
      const kept = database({ row: row({ status: 'PRACTICE', ...over }) });
      expect(await kept.repository.endLive(ID, { ...write, sfuGuard: guard })).toBeNull();
      expect(kept.log).not.toContain('delete row');
    }
  });
});

describe('the cap: one write that deletes, and what it deleted is what the caller closes', () => {
  it('returns the ids the statement deleted', async () => {
    const calls: string[] = [];
    const repository = new SwipeLiveRepository({
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        calls.push(strings.join('?'));
        expect(values).toEqual([NOW]);
        return [{ id: ID }, { id: OLD }];
      },
    } as never);
    expect(await repository.deleteExpiredPractices(NOW)).toEqual([ID, OLD]);
    expect(calls[0]).toContain("status = 'PRACTICE'");
  });
});
