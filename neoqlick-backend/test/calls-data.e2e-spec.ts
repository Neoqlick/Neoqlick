import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfigModule } from '../src/config/config.module.js';
import {
  callerView,
  decideTransition,
  logExpiresAtOf,
  ringExpiresAtOf,
} from '../src/modules/calls/calls.rules.js';
import { CallsRepository } from '../src/modules/calls/calls.repository.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The data of the video calls against a real database: the expand migration as the previous API
 * would meet it (inserts that know nothing of the new columns), the table's checks, the repository
 * and the deletion with the account. The rules themselves are unit-tested in calls.rules.spec.ts.
 */
describe('video call data (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  const NOW = new Date('2026-12-18T10:00:00.000Z');
  let prisma: PrismaService;
  let repo: CallsRepository;
  const users: string[] = [];

  const makeUser = async (label: string) => {
    const user = await prisma.user.create({
      data: {
        email: `calls-${tag}-${label}@example.test`,
        name: label,
        role: 'CLIENT',
        passwordHash: 'x',
      },
    });
    users.push(user.id);
    return user.id;
  };

  const newCall = (callerId: string, calleeId: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    app: 'SWIPE' as const,
    callerId,
    calleeId,
    tieId: randomUUID(),
    createdAt: NOW,
    ringExpiresAt: ringExpiresAtOf(NOW),
    expiresAt: logExpiresAtOf(NOW),
    notRung: false,
    ...over,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, PrismaModule],
      providers: [CallsRepository],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    repo = moduleRef.get(CallsRepository);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  describe('the previous API against the new schema', () => {
    it('inserts a profile and a report with the old column lists and gets the defaults', async () => {
      const a = await makeUser('old-a');
      const b = await makeUser('old-b');
      // Exactly the columns the previous API wrote: none of `calls_on`, `call_id`, `call_info`.
      await prisma.$executeRaw`INSERT INTO swipe_profiles (user_id, adult_confirmed_at, terms_version, terms_accepted_at, updated_at)
        VALUES (${a}::uuid, now(), 'v', now(), now())`;
      await prisma.$executeRaw`INSERT INTO cruising_profiles (user_id, birth_year, terms_version, accepted_at, updated_at)
        VALUES (${a}::uuid, 1990, 'v', now(), now())`;
      await prisma.$executeRaw`INSERT INTO swipe_reports (id, reported_id, reason) VALUES (${randomUUID()}::uuid, ${a}::uuid, 'SPAM')`;
      await prisma.$executeRaw`INSERT INTO cruising_reports (id, reporter_id, target_type, reason)
        VALUES (${randomUUID()}::uuid, ${b}::uuid, 'PROFILE', 'SPAM')`;

      expect(await prisma.swipeProfile.findUnique({ where: { userId: a } })).toMatchObject({
        callsOn: true,
      });
      expect(await prisma.cruisingProfile.findUnique({ where: { userId: a } })).toMatchObject({
        callsOn: true,
      });
      expect(await prisma.swipeReport.findFirst({ where: { reportedId: a } })).toMatchObject({
        callId: null,
        callInfo: null,
      });
      expect(await prisma.cruisingReport.findFirst({ where: { reporterId: b } })).toMatchObject({
        callId: null,
        callInfo: null,
      });
    });

    it('stores a call seat in the SFU seat table with the new enum value', async () => {
      const room = `ac_${tag}`;
      await prisma.sfuSeat.create({
        data: { room, identity: 'p_x', kind: 'CALL', units: 3, expiresAt: NOW },
      });
      expect(await prisma.sfuSeat.count({ where: { room, kind: 'CALL' } })).toBe(1);
      await prisma.sfuSeat.deleteMany({ where: { room } });
    });
  });

  describe('the checks of the table', () => {
    it('refuses what the spec forbids', async () => {
      const a = await makeUser('chk-a');
      const b = await makeUser('chk-b');
      const base = newCall(a, b);
      const insert = (over: Record<string, unknown>) =>
        prisma.$transaction((db) => repo.create(db, { ...base, id: randomUUID(), ...over }));
      const first = await insert({});
      expect(first).toMatchObject({ state: 'RINGING' });
      // Only Swipe and Cruising have calls.
      await expect(insert({ app: 'VIDEOCHAT' })).rejects.toThrow(/adult_calls_app_check/);
      // A person does not call themselves.
      await expect(insert({ calleeId: a })).rejects.toThrow(/adult_calls_parties_check/);
      // The log is never kept past 30 days, and ends after it began.
      await expect(
        insert({ expiresAt: new Date(NOW.getTime() + 31 * 24 * 3600 * 1000) }),
      ).rejects.toThrow(/adult_calls_retention_check/);
      await expect(insert({ expiresAt: NOW })).rejects.toThrow(/adult_calls_retention_check/);
      await expect(insert({ ringExpiresAt: NOW })).rejects.toThrow(/adult_calls_ring_check/);
      // An ended call has a reason and an end time; an open one has neither.
      await expect(
        prisma.$executeRaw`UPDATE adult_calls SET state = 'ENDED' WHERE id = ${first.id}::uuid`,
      ).rejects.toThrow(/adult_calls_ended_check/);
      await expect(
        prisma.$executeRaw`UPDATE adult_calls SET end_reason = 'MISSED' WHERE id = ${first.id}::uuid`,
      ).rejects.toThrow(/adult_calls_ended_check/);
      // Ended with a reason and an end time but nobody who ended it.
      await expect(
        prisma.$executeRaw`UPDATE adult_calls SET state = 'ENDED', end_reason = 'MISSED', ended_at = now() WHERE id = ${first.id}::uuid`,
      ).rejects.toThrow(/adult_calls_ended_check/);
      // A running call has been answered.
      await expect(
        prisma.$executeRaw`UPDATE adult_calls SET state = 'ACTIVE' WHERE id = ${first.id}::uuid`,
      ).rejects.toThrow(/adult_calls_active_check/);
    });

    it('accepts a retention of exactly 30 days', async () => {
      const a = await makeUser('ret-a');
      const b = await makeUser('ret-b');
      const row = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * 24 * 3600 * 1000);
    });
  });

  describe('the repository', () => {
    it('writes a call, locks it, applies a decided change once, and reads it as the rules say', async () => {
      const a = await makeUser('rep-a');
      const b = await makeUser('rep-b');
      const call = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      expect(call).toMatchObject({ state: 'RINGING', endReason: null, answeredAt: null });

      const accepted = await repo.transaction(async (db) => {
        await repo.lockPersons(db, a, b);
        const row = await repo.lockRow(db, call.id);
        const decision = decideTransition(
          row!,
          { type: 'ACCEPT' },
          'CALLEE',
          new Date(NOW.getTime() + 5000),
        );
        if (decision.outcome !== 'apply') throw new Error('expected apply');
        return repo.applyPatch(db, call.id, row!.state, decision.patch);
      });
      expect(accepted).toBe(true);
      expect(await repo.find(call.id)).toMatchObject({ state: 'ACTIVE' });

      // The same decision again: the row has moved on, so the guarded update changes nothing.
      const again = await repo.transaction((db) =>
        repo.applyPatch(db, call.id, 'RINGING', {
          state: 'ENDED',
          endReason: 'MISSED',
          endedBy: 'SYSTEM',
          answeredAt: null,
          endedAt: NOW,
          callerClosedAt: null,
        }),
      );
      expect(again).toBe(false);
      expect(await repo.transaction((db) => repo.lockRow(db, randomUUID()))).toBeNull();
    });

    it('two transactions on one person take turns on the person lock', async () => {
      const a = await makeUser('lock-a');
      const b = await makeUser('lock-b');
      const c = await makeUser('lock-c');
      const order: string[] = [];
      const gate: { open: () => void } = { open: () => undefined };
      const held = new Promise<void>((resolve) => (gate.open = resolve));
      const first = repo.transaction(async (db) => {
        await repo.lockPersons(db, b, a);
        order.push('first has it');
        await held;
        order.push('first done');
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const second = repo.transaction(async (db) => {
        await repo.lockPersons(db, c, b);
        order.push('second has it');
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(order).toEqual(['first has it']);
      gate.open();
      await Promise.all([first, second]);
      expect(order).toEqual(['first has it', 'first done', 'second has it']);
    });

    it('lists the calls that may count as open, and the rules choose from them', async () => {
      const a = await makeUser('open-a');
      const b = await makeUser('open-b');
      const real = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      const hidden = await prisma.$transaction((db) =>
        repo.create(db, newCall(a, b, { id: randomUUID(), notRung: true })),
      );
      const done = await prisma.$transaction((db) =>
        repo.create(db, newCall(a, b, { id: randomUUID() })),
      );
      await prisma.adultCall.update({
        where: { id: done.id },
        data: { state: 'ENDED', endReason: 'HANGUP', endedBy: 'CALLER', endedAt: NOW },
      });
      const soon = new Date(NOW.getTime() + 1000);
      const mine = await repo.openCallsOf(prisma, a, soon);
      expect(mine.map((row) => row.id).toSorted()).toEqual([real.id, hidden.id].toSorted());
      // The callee's list has the same rows; the rules decide that the never-rung one is not theirs.
      expect(await repo.openCallsOf(prisma, b, soon, 'CRUISING')).toEqual([]);
      expect(callerView(hidden, soon)).toBe('RINGING');
      // Past the ring, the never-rung call is no longer listed.
      const late = new Date(NOW.getTime() + 31_000);
      expect((await repo.openCallsOf(prisma, a, late)).map((row) => row.id)).toEqual([real.id]);
      // Closing the caller's view takes it out at once.
      expect(await repo.closeCallerView(prisma, hidden.id, soon)).toBe(true);
      expect(await repo.closeCallerView(prisma, hidden.id, soon)).toBe(false);
      expect((await repo.openCallsOf(prisma, a, soon)).map((row) => row.id)).toEqual([real.id]);
    });

    it('counts starts for the limits from the table itself', async () => {
      const a = await makeUser('cnt-a');
      const b = await makeUser('cnt-b');
      const c = await makeUser('cnt-c');
      const mk = async (
        calleeId: string,
        minutesAgo: number,
        reason?: 'DECLINED' | 'MISSED' | 'HANGUP',
      ) => {
        const createdAt = new Date(NOW.getTime() - minutesAgo * 60_000);
        const row = await prisma.$transaction((db) =>
          repo.create(
            db,
            newCall(a, calleeId, {
              createdAt,
              ringExpiresAt: ringExpiresAtOf(createdAt),
              expiresAt: logExpiresAtOf(createdAt),
            }),
          ),
        );
        if (reason) {
          await prisma.adultCall.update({
            where: { id: row.id },
            data: {
              state: 'ENDED',
              endReason: reason,
              endedBy: 'SYSTEM',
              endedAt: createdAt,
              answeredAt: reason === 'HANGUP' ? createdAt : null,
            },
          });
        }
      };
      await mk(b, 5, 'DECLINED');
      await mk(b, 20, 'MISSED');
      await mk(b, 30, 'HANGUP');
      await mk(b, 59.5);
      await mk(b, 90, 'DECLINED');
      await mk(c, 10, 'DECLINED');
      await mk(c, 600);
      const counts = await repo.transaction((db) => repo.countsFor(db, a, b, NOW));
      expect(counts).toEqual({
        unansweredHourToCallee: 3,
      });
    });

    it('reads a person calls of the 30 days, and the calls between two people', async () => {
      const a = await makeUser('log-a');
      const b = await makeUser('log-b');
      const c = await makeUser('log-c');
      const fresh = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      const reverse = await prisma.$transaction((db) =>
        repo.create(db, newCall(b, a, { id: randomUUID() })),
      );
      await prisma.$transaction((db) => repo.create(db, newCall(a, c, { id: randomUUID() })));
      const old = new Date(NOW.getTime() - 31 * 24 * 3600 * 1000);
      await prisma.$transaction((db) =>
        repo.create(
          db,
          newCall(a, b, {
            id: randomUUID(),
            createdAt: old,
            ringExpiresAt: ringExpiresAtOf(old),
            expiresAt: logExpiresAtOf(old),
          }),
        ),
      );
      expect(await repo.callsOf(a, NOW)).toHaveLength(3);
      expect((await repo.callsBetween(a, b, NOW)).map((row) => row.id).toSorted()).toEqual(
        [fresh.id, reverse.id].toSorted(),
      );
    });

    it('deletes what is past its 30 days, in batches, and nothing else', async () => {
      const a = await makeUser('del-a');
      const b = await makeUser('del-b');
      const old = new Date(NOW.getTime() - 31 * 24 * 3600 * 1000);
      for (let i = 0; i < 3; i++) {
        await prisma.$transaction((db) =>
          repo.create(
            db,
            newCall(a, b, {
              id: randomUUID(),
              createdAt: old,
              ringExpiresAt: ringExpiresAtOf(old),
              expiresAt: logExpiresAtOf(old),
            }),
          ),
        );
      }
      const keep = await prisma.$transaction((db) =>
        repo.create(db, newCall(a, b, { id: randomUUID() })),
      );
      expect(await prisma.adultCall.count({ where: { callerId: a } })).toBe(4);
      // Only this test's rows can be old enough to fall in a batch of one person, so loop on them.
      let total = 0;
      for (;;) {
        const deleted = await repo.deleteExpired(NOW, 2);
        total += deleted;
        if (deleted === 0) break;
        expect(deleted).toBeLessThanOrEqual(2);
      }
      expect(total).toBeGreaterThanOrEqual(3);
      expect(
        (await prisma.adultCall.findMany({ where: { callerId: a } })).map((row) => row.id),
      ).toEqual([keep.id]);
      // Idempotent.
      expect(await repo.deleteExpired(NOW, 1000)).toBe(0);
    });

    it('finds the rows the sweep must close: a ring that is over, and the running calls', async () => {
      const a = await makeUser('swp-a');
      const b = await makeUser('swp-b');
      const ringingRow = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      const hidden = await prisma.$transaction((db) =>
        repo.create(db, newCall(a, b, { id: randomUUID(), notRung: true })),
      );
      const running = await prisma.$transaction((db) =>
        repo.create(db, newCall(a, b, { id: randomUUID() })),
      );
      await prisma.adultCall.update({
        where: { id: running.id },
        data: { state: 'ACTIVE', answeredAt: NOW },
      });
      const over = new Date(NOW.getTime() + 31_000);
      const ids = (await repo.ringOverBefore(over, 1000)).map((row) => row.id);
      expect(ids).toContain(ringingRow.id);
      expect(ids).toContain(hidden.id);
      expect(ids).not.toContain(running.id);
      expect((await repo.ringOverBefore(NOW, 1000)).map((row) => row.id)).not.toContain(
        ringingRow.id,
      );
      const active = (await repo.activeCalls(1000)).map((row) => row.id);
      expect(active).toContain(running.id);
      // The pages follow one another with no call missed or repeated.
      const paged: string[] = [];
      for (;;) {
        const page = await repo.activeCalls(1, paged.at(-1));
        if (page.length === 0) break;
        paged.push(page[0]!.id);
      }
      expect(paged).toEqual(active);
      // A call still running outlives its 30 days; it goes once it ends.
      const past = new Date(NOW.getTime() + 1);
      await prisma.adultCall.update({ where: { id: running.id }, data: { expiresAt: past } });
      await repo.deleteExpired(past, 1000);
      expect(await prisma.adultCall.count({ where: { id: running.id } })).toBe(1);
    });
  });

  describe('the deletion of an account', () => {
    it('deletes the rows where they are either party, and nobody else', async () => {
      const a = await makeUser('acc-a');
      const b = await makeUser('acc-b');
      const c = await makeUser('acc-c');
      await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      await prisma.$transaction((db) => repo.create(db, newCall(c, a, { id: randomUUID() })));
      const other = await prisma.$transaction((db) =>
        repo.create(db, newCall(b, c, { id: randomUUID() })),
      );
      await prisma.user.delete({ where: { id: a } });
      expect(
        await prisma.adultCall.count({ where: { OR: [{ callerId: a }, { calleeId: a }] } }),
      ).toBe(0);
      expect(await prisma.adultCall.findUnique({ where: { id: other.id } })).not.toBeNull();
    });

    it('keeps a report copy of the call after the call row is gone', async () => {
      const a = await makeUser('rpt-a');
      const b = await makeUser('rpt-b');
      const call = await prisma.$transaction((db) => repo.create(db, newCall(a, b)));
      const info = {
        app: 'SWIPE',
        role: 'CALLER',
        startedAt: NOW.toISOString(),
        answeredAt: null,
        endedAt: null,
        endReason: null,
      };
      const report = await prisma.swipeReport.create({
        data: {
          reportedId: b,
          reporterId: a,
          reason: 'HARASSMENT',
          callId: call.id,
          callInfo: info,
        },
      });
      await prisma.adultCall.delete({ where: { id: call.id } });
      expect(await prisma.swipeReport.findUnique({ where: { id: report.id } })).toMatchObject({
        callId: call.id,
        callInfo: info,
      });
    });
  });
});
