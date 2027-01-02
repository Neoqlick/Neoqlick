import { describe, expect, it } from 'vitest';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveScheduleRepository } from './swipe-live-schedule.repository.js';

/**
 * The statements of the scheduled Lives and of the claim that links them. The database is a script:
 * each raw statement is recorded (text and values, in order) and answered from a queue, so what is
 * checked is the order of the locks, the conditions each write carries and what is read again inside
 * the transaction. The races themselves are in `test/swipe-live-schedule.e2e-spec.ts`.
 */

const NOW = new Date('2026-12-25T12:00:00.000Z');
const STREAM = '11111111-1111-4111-8111-111111111111';
const SCHEDULE = '22222222-2222-4222-8222-222222222222';
const HOST = '33333333-3333-4333-8333-333333333333';
const HOUR = 3_600_000;

interface Statement {
  text: string;
  values: unknown[];
}

/** A tagged template flattened: a nested `Prisma.sql` is written into the text, its values after. */
function flatten(strings: readonly string[], values: unknown[]): Statement {
  let text = '';
  const out: unknown[] = [];
  strings.forEach((part, index) => {
    text += part;
    if (index >= values.length) return;
    const value = values[index];
    if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
      const inner = flatten(
        (value as { strings: readonly string[] }).strings,
        (value as { values: unknown[] }).values,
      );
      text += inner.text;
      out.push(...inner.values);
    } else {
      text += '?';
      out.push(value);
    }
  });
  return { text: text.replace(/\s+/g, ' ').trim(), values: out };
}

/** Answers each raw statement from `answers` in order (an empty answer when it runs out). */
function script(answers: unknown[][] = [], options: { fail?: (attempt: number) => unknown } = {}) {
  const statements: Statement[] = [];
  const calls: { model: string; method: string; args: unknown }[] = [];
  let next = 0;
  let transactions = 0;
  const answer = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push(flatten(strings, values));
    return answers[next++] ?? [];
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args: unknown) => {
          calls.push({ model: name, method, args });
          return method === 'deleteMany' || method === 'createMany' ? { count: 1 } : [];
        },
      },
    );
  const prisma: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === '$queryRaw') return answer;
        if (property === '$executeRaw')
          return async (...args: Parameters<typeof answer>) => {
            await answer(...args);
            return 0;
          };
        if (property === '$transaction') {
          return async (run: (tx: unknown) => unknown) => {
            transactions += 1;
            const failure = options.fail?.(transactions);
            if (failure) throw failure;
            return run(prisma);
          };
        }
        return model(property);
      },
    },
  );
  return { prisma, statements, calls, transactions: () => transactions };
}

const claim = (answers: unknown[][]) => {
  const t = script(answers);
  const repository = new SwipeLiveRepository(t.prisma as never);
  return { t, run: () => repository.claimStartNotified(STREAM, NOW) };
};

describe("the claim of a start links the host's schedule", () => {
  it('writes the Live first, then reads and locks the nearest schedule, then links it, in one transaction', async () => {
    const { t, run } = claim([
      [{ host_id: HOST, audience: 'DECK' }],
      [{ id: SCHEDULE, title: 'Friday' }],
    ]);
    expect(await run()).toEqual({ hostId: HOST, audience: 'DECK', scheduleId: SCHEDULE });
    expect(t.transactions()).toBe(1);
    const [live, pick, link, title] = t.statements;
    expect(live!.text).toMatch(/^UPDATE swipe_live_streams SET start_notified_at = \?/);
    expect(live!.text).toContain("status = 'LIVE'");
    expect(live!.text).toContain('sfu_room IS NOT NULL');
    expect(live!.text).toContain('start_notified_at IS NULL');
    expect(pick!.text).toMatch(/^SELECT id, title FROM swipe_live_schedules/);
    expect(pick!.text).toContain('live_id IS NULL');
    expect(pick!.text).toContain('FOR UPDATE');
    expect(link!.text).toMatch(
      /^UPDATE swipe_live_schedules SET live_id = \?::uuid WHERE id = \?::uuid/,
    );
    expect(link!.values).toEqual([STREAM, SCHEDULE]);
    expect(title!.text).toContain("title = ''");
    expect(title!.values).toEqual(['Friday', STREAM]);
    expect(t.statements).toHaveLength(4);
  });

  it("looks for the host's own schedule within an hour of now, before or after, the nearest first", async () => {
    const { t, run } = claim([[{ host_id: HOST, audience: 'DECK' }], []]);
    await run();
    const pick = t.statements[1]!;
    expect(pick.text).toContain('host_id = ?::uuid');
    expect(pick.text).toContain('starts_at BETWEEN ?::timestamptz AND ?::timestamptz');
    expect(pick.text).toMatch(
      /ORDER BY abs\(extract\(epoch FROM \(starts_at - \?::timestamptz\)\)\), id LIMIT 1/,
    );
    expect(pick.values).toEqual([
      HOST,
      new Date(NOW.getTime() - HOUR),
      new Date(NOW.getTime() + HOUR),
      NOW,
    ]);
  });

  it('claims nothing and reads no schedule when another caller got the Live first', async () => {
    const { t, run } = claim([[]]);
    expect(await run()).toBeNull();
    expect(t.statements).toHaveLength(1);
  });

  it('links nothing when the host has no schedule near: the Live and its title are as they were', async () => {
    const { t, run } = claim([[{ host_id: HOST, audience: 'MATCHES' }], []]);
    expect(await run()).toEqual({ hostId: HOST, audience: 'MATCHES', scheduleId: null });
    expect(t.statements).toHaveLength(2);
  });

  it("does not touch the Live's title when the schedule has none", async () => {
    const { t, run } = claim([
      [{ host_id: HOST, audience: 'DECK' }],
      [{ id: SCHEDULE, title: '' }],
    ]);
    expect(await run()).toMatchObject({ scheduleId: SCHEDULE });
    expect(t.statements).toHaveLength(3);
    expect(t.statements.some((statement) => statement.text.includes('SET title'))).toBe(false);
  });

  it('only fills a title the Live does not have (the write is conditional on an empty one)', async () => {
    const { t, run } = claim([
      [{ host_id: HOST, audience: 'DECK' }],
      [{ id: SCHEDULE, title: 'Friday' }],
    ]);
    await run();
    expect(t.statements[3]!.text).toMatch(
      /^UPDATE swipe_live_streams SET title = \? WHERE id = \?::uuid AND title = ''$/,
    );
  });

  it("is repeated when the database finds a deadlock with an account's deletion, and nothing else", async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const t = script([[{ host_id: HOST, audience: 'DECK' }], []], {
      fail: (attempt) => (attempt === 1 ? deadlock : null),
    });
    const repository = new SwipeLiveRepository(t.prisma as never);
    expect(await repository.claimStartNotified(STREAM, NOW)).toEqual({
      hostId: HOST,
      audience: 'DECK',
      scheduleId: null,
    });
    expect(t.transactions()).toBe(2);

    const failing = script([], { fail: () => new Error('database down') });
    await expect(
      new SwipeLiveRepository(failing.prisma as never).claimStartNotified(STREAM, NOW),
    ).rejects.toThrow('database down');
    expect(failing.transactions()).toBe(1);
  });
});

describe("the reminders are written under the schedule's lock", () => {
  const floor = new Date(NOW.getTime() - HOUR);

  it('"Remind me" locks the card FOR SHARE as upcoming, then writes, in one transaction', async () => {
    const t = script([[{ id: SCHEDULE }]]);
    const repository = new SwipeLiveScheduleRepository(t.prisma as never);
    expect(await repository.addReminder(SCHEDULE, 'me', floor)).toBe(true);
    expect(t.transactions()).toBe(1);
    expect(t.statements[0]!.text).toContain('live_id IS NULL');
    expect(t.statements[0]!.text).toMatch(/FOR SHARE$/);
    expect(t.statements[0]!.values).toEqual([SCHEDULE, floor]);
    expect(t.calls).toEqual([
      {
        model: 'swipeLiveReminder',
        method: 'createMany',
        args: { data: [{ scheduleId: SCHEDULE, userId: 'me' }], skipDuplicates: true },
      },
    ]);
  });

  it('writes nothing when the card is linked, gone or overdue by the time the lock is taken', async () => {
    const t = script([[]]);
    const repository = new SwipeLiveScheduleRepository(t.prisma as never);
    expect(await repository.addReminder(SCHEDULE, 'me', floor)).toBe(false);
    expect(t.calls).toEqual([]);
  });

  it("taking one back takes the same lock and deletes only the caller's own row", async () => {
    const t = script([[{ id: SCHEDULE }]]);
    await new SwipeLiveScheduleRepository(t.prisma as never).removeReminder(SCHEDULE, 'me');
    expect(t.statements[0]!.text).toContain('live_id IS NULL');
    expect(t.statements[0]!.text).toMatch(/FOR SHARE$/);
    expect(t.calls).toEqual([
      {
        model: 'swipeLiveReminder',
        method: 'deleteMany',
        args: { where: { scheduleId: SCHEDULE, userId: 'me' } },
      },
    ]);
  });

  it('taking one back after the link deletes nothing: the set is frozen', async () => {
    const t = script([[]]);
    await new SwipeLiveScheduleRepository(t.prisma as never).removeReminder(SCHEDULE, 'me');
    expect(t.calls).toEqual([]);
  });

  it('both are repeated on a deadlock', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    for (const run of [
      (repository: SwipeLiveScheduleRepository) => repository.addReminder(SCHEDULE, 'me', floor),
      (repository: SwipeLiveScheduleRepository) => repository.removeReminder(SCHEDULE, 'me'),
    ]) {
      const t = script([[{ id: SCHEDULE }]], {
        fail: (attempt) => (attempt === 1 ? deadlock : null),
      });
      await run(new SwipeLiveScheduleRepository(t.prisma as never));
      expect(t.transactions()).toBe(2);
    }
  });
});

describe('what changes a card demands that it is not linked', () => {
  it("a change is one write on the host's own unlinked card and answers it", async () => {
    const t = script([[{ id: SCHEDULE, title: 'New', starts_at: NOW }]]);
    const row = await new SwipeLiveScheduleRepository(t.prisma as never).update(SCHEDULE, HOST, {
      title: 'New',
    });
    expect(row).toEqual({ id: SCHEDULE, title: 'New', startsAt: NOW });
    const text = t.statements[0]!.text;
    expect(text).toContain('id = ?::uuid AND host_id = ?::uuid AND live_id IS NULL');
    expect(text).toContain('RETURNING');
    expect(t.statements[0]!.values.slice(-2)).toEqual([SCHEDULE, HOST]);
  });

  it("is null for a card that is not the host's, is gone or is linked", async () => {
    const t = script([[]]);
    expect(
      await new SwipeLiveScheduleRepository(t.prisma as never).update(SCHEDULE, HOST, {
        title: 'x',
      }),
    ).toBeNull();
  });

  it("the host's delete and the round's delete are different: the first never takes a linked card", async () => {
    const t = script();
    const repository = new SwipeLiveScheduleRepository(t.prisma as never);
    await repository.removeOwn(SCHEDULE, HOST);
    await repository.deleteLinked(SCHEDULE);
    expect(t.calls.map((call) => call.args)).toEqual([
      { where: { id: SCHEDULE, hostId: HOST, liveId: null } },
      { where: { id: SCHEDULE, liveId: { not: null } } },
    ]);
  });

  it('the clean-up of a restart takes only cards whose Live was claimed before the process started', async () => {
    const t = script();
    const cut = new Date(NOW.getTime() - HOUR);
    await new SwipeLiveScheduleRepository(t.prisma as never).deleteLinkedBefore(cut);
    const { text, values } = t.statements[0]!;
    expect(text).toContain('USING swipe_live_streams l WHERE l.id = s.live_id');
    expect(text).toContain('l.start_notified_at IS NULL OR l.start_notified_at < ?::timestamptz');
    expect(values).toEqual([cut]);
  });

  it("the team's list applies its cursor and takes the page it is told", async () => {
    const t = script();
    const repository = new SwipeLiveScheduleRepository(t.prisma as never);
    await repository.adminList(NOW, { startsAt: NOW, id: SCHEDULE }, 51);
    expect(t.calls[0]!.args).toMatchObject({
      take: 51,
      where: {
        liveId: null,
        OR: [{ startsAt: { gt: NOW } }, { startsAt: NOW, id: { gt: SCHEDULE } }],
      },
    });
  });

  it("the team's removal never takes a linked card either (its round finishes it)", async () => {
    const t = script([[{ id: SCHEDULE, host_id: HOST }]]);
    expect(await new SwipeLiveScheduleRepository(t.prisma as never).adminRemove(SCHEDULE)).toEqual({
      id: SCHEDULE,
      hostId: HOST,
    });
    expect(t.statements[0]!.text).toContain('live_id IS NULL');
  });
});

describe('the sweep', () => {
  it('is one statement: the unlinked an hour overdue, and the linked whose Live is not on air', async () => {
    const t = script();
    const before = new Date(NOW.getTime() - HOUR);
    await new SwipeLiveScheduleRepository(t.prisma as never).sweep(before);
    expect(t.statements).toHaveLength(1);
    const { text, values } = t.statements[0]!;
    expect(text).toContain('s.live_id IS NULL AND s.starts_at < ?::timestamptz');
    expect(text).toContain(
      "s.live_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM swipe_live_streams l WHERE l.id = s.live_id AND l.status = 'LIVE' )",
    );
    expect(values).toEqual([before]);
  });
});

describe('the list asks for the next card of each host first and applies the cursor after', () => {
  const floor = new Date(NOW.getTime() - HOUR);

  it('picks one card per host in a subquery that the cursor and the limit wrap', async () => {
    const t = script([[{ id: SCHEDULE, host_id: HOST, title: 'T', starts_at: NOW }]]);
    const rows = await new SwipeLiveScheduleRepository(t.prisma as never).nextPerHost(
      'me',
      { startsAt: NOW, id: STREAM },
      floor,
      40,
    );
    expect(rows).toEqual([{ id: SCHEDULE, hostId: HOST, title: 'T', startsAt: NOW }]);
    const { text, values } = t.statements[0]!;
    const inner = text.slice(text.indexOf('(') + 1, text.indexOf(') n'));
    expect(inner).toContain('DISTINCT ON (host_id)');
    expect(inner).toContain('live_id IS NULL');
    expect(inner).toContain('host_id <> ?::uuid');
    expect(inner).toContain('ORDER BY host_id, starts_at, id');
    // The cursor is outside: a second page can never show a host's second card.
    expect(inner).not.toContain('(n.starts_at, n.id) >');
    expect(text.slice(text.indexOf(') n'))).toContain(
      'WHERE (n.starts_at, n.id) > (?::timestamptz, ?::uuid)',
    );
    expect(text).toMatch(/ORDER BY n\.starts_at, n\.id LIMIT \?$/);
    expect(values).toEqual([floor, 'me', NOW, STREAM, 40]);
  });

  it('has no cursor condition for the first page', async () => {
    const t = script([[]]);
    await new SwipeLiveScheduleRepository(t.prisma as never).nextPerHost(
      'me',
      undefined,
      floor,
      40,
    );
    expect(t.statements[0]!.text).not.toContain('(n.starts_at, n.id) >');
    expect(t.statements[0]!.values).toEqual([floor, 'me', 40]);
  });
});
