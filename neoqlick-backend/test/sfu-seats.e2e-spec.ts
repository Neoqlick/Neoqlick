import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SfuCapacityService } from '../src/common/sfu/sfu-capacity.service.js';
import { SfuRevocationService } from '../src/common/sfu/sfu-revocation.service.js';
import { SfuSeatRepository } from '../src/common/sfu/sfu-seat.repository.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { AppConfigModule } from '../src/config/config.module.js';
import { SfuRevocationRepository } from '../src/common/sfu/sfu-revocation.repository.js';

/**
 * The SFU's seats and revocations against a real database: the one budget under concurrency, the
 * 60% and 80% shares, rejoin and release. Case table: sfu-capacity.rules.ts.
 */
describe('SFU seats and revocations (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  const room = (n: string) => `t${tag}_${n}`;
  const BUDGET = 40;
  const NOW = new Date('2026-12-18T10:00:00Z');
  let prisma: PrismaService;
  let seats: SfuSeatRepository;
  let capacity: SfuCapacityService;
  let revocations: SfuRevocationService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, PrismaModule],
      providers: [SfuSeatRepository, SfuRevocationRepository],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    seats = moduleRef.get(SfuSeatRepository);
    capacity = new SfuCapacityService({ sfuBudgetUnits: BUDGET } as AppConfigService, seats);
    revocations = new SfuRevocationService(moduleRef.get(SfuRevocationRepository));
    // The budget is global: nothing of another run may hold units.
    await prisma.sfuSeat.deleteMany({});
  });

  afterAll(async () => {
    await prisma.sfuSeat.deleteMany({ where: { room: { startsWith: `t${tag}_` } } });
    await prisma.sfuRevocation.deleteMany({ where: { room: { startsWith: `t${tag}_` } } });
    await prisma.$disconnect();
  });

  const held = async () =>
    (
      await prisma.sfuSeat.aggregate({
        _sum: { units: true },
        where: { releasedAt: null, room: { startsWith: `t${tag}_` } },
      })
    )._sum.units ?? 0;

  const liveUnits = async (now: Date) =>
    (
      await prisma.sfuSeat.aggregate({
        _sum: { units: true },
        where: { releasedAt: null, expiresAt: { gt: now }, room: { startsWith: `t${tag}_` } },
      })
    )._sum.units ?? 0;

  it('C2 and C3 under concurrency: twenty tokens at once never pass the budget', async () => {
    // 40 units, Videochat's share 32: 10 participants of 3 units fit, the other 10 are refused.
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        capacity.reserve(room('race'), `p_${i}`, 'VIDEOCHAT', NOW),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(await held()).toBe(30);
    await seats.releaseRoom(room('race'), NOW);
    expect(await held()).toBe(0);
  });

  it('C1: a rejoin is never refused and never counted twice, even with the budget full', async () => {
    for (let i = 0; i < 10; i += 1)
      await capacity.reserve(room('rejoin'), `p_${i}`, 'VIDEOCHAT', NOW);
    expect(await capacity.reserve(room('rejoin'), 'p_new', 'VIDEOCHAT', NOW)).toBe(false);
    expect(await capacity.reserve(room('rejoin'), 'p_3', 'VIDEOCHAT', NOW)).toBe(true);
    expect(await held()).toBe(30);
    await seats.releaseRoom(room('rejoin'), NOW);
  });

  it('C4, C7 and C8: Live stops at 60%, and neither share starves the other', async () => {
    // Live: 24 of 40 units. Six hosts of 4 units fill it; a viewer is refused.
    for (let i = 0; i < 6; i += 1) {
      expect(await capacity.reserve(room('live'), `h_${i}`, 'LIVE_PUBLISHER', NOW)).toBe(true);
    }
    expect(await capacity.reserve(room('live'), 'v_a', 'LIVE_VIEWER', NOW)).toBe(false);
    // C7: Videochat is still admitted. It takes up to 16 units more (40 in all).
    for (let i = 0; i < 5; i += 1) {
      expect(await capacity.reserve(room('vc'), `p_${i}`, 'VIDEOCHAT', NOW)).toBe(true);
    }
    // 24 + 15 = 39: one more participant would pass the whole budget.
    expect(await capacity.reserve(room('vc'), 'p_5', 'VIDEOCHAT', NOW)).toBe(false);
    await seats.releaseRoom(room('live'), NOW);
    await seats.releaseRoom(room('vc'), NOW);
    // C8: with Videochat at its 32 units, a Live host (4) still fits.
    for (let i = 0; i < 10; i += 1) await capacity.reserve(room('vc2'), `p_${i}`, 'VIDEOCHAT', NOW);
    expect(await capacity.reserve(room('vc2'), 'p_x', 'VIDEOCHAT', NOW)).toBe(false);
    expect(await capacity.reserve(room('live2'), 'h_a', 'LIVE_PUBLISHER', NOW)).toBe(true);
    await seats.releaseRoom(room('vc2'), NOW);
    await seats.releaseRoom(room('live2'), NOW);
  });

  it('C6: a released seat frees its units, and an expired one stops counting', async () => {
    for (let i = 0; i < 10; i += 1) await capacity.reserve(room('rel'), `p_${i}`, 'VIDEOCHAT', NOW);
    expect(await capacity.reserve(room('rel'), 'p_new', 'VIDEOCHAT', NOW)).toBe(false);
    await capacity.release(room('rel'), 'p_0', NOW);
    expect(await capacity.reserve(room('rel'), 'p_new', 'VIDEOCHAT', NOW)).toBe(true);
    // The token's seat lasts 150 s: after that it no longer counts, with no sweep having run.
    const later = new Date(NOW.getTime() + 151_000);
    expect(await capacity.reserve(room('rel'), 'p_late', 'VIDEOCHAT', later)).toBe(true);
    expect(await liveUnits(later)).toBe(3);
    await seats.releaseRoom(room('rel'), later);
  });

  it('a confirmed join lasts until the room ends, and an unused seat is released after its expiry', async () => {
    await capacity.reserve(room('join'), 'p_in', 'VIDEOCHAT', NOW);
    await capacity.reserve(room('join'), 'p_out', 'VIDEOCHAT', NOW);
    const roomEnd = new Date(NOW.getTime() + 7_200_000);
    await capacity.confirmJoined(room('join'), 'p_in', roomEnd, NOW);
    const later = new Date(NOW.getTime() + 200_000);
    expect(await liveUnits(later)).toBe(3);
    // The reconcile: nobody of the room is in the SFU, only the expired seat is released.
    expect(await capacity.releaseAbsent(room('join'), [], later)).toBe(1);
    const rows = await prisma.sfuSeat.findMany({
      where: { room: room('join') },
      orderBy: { identity: 'asc' },
    });
    expect(rows.map((r) => [r.identity, r.releasedAt !== null])).toEqual([
      ['p_in', false],
      ['p_out', true],
    ]);
    await seats.releaseRoom(room('join'), later);
  });

  it('the room as the SFU lists it: a lost join is confirmed, a lost leave frees the seat', async () => {
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000);
    const end = at(7_200);
    for (const who of ['v_in', 'v_gone', 'v_new', 'v_coming']) {
      await capacity.reserve(room('sync'), who, 'LIVE_VIEWER', NOW);
    }
    await capacity.reserve(room('sync'), 'h_a', 'LIVE_PUBLISHER', NOW);
    await capacity.confirmJoined(room('sync'), 'v_gone', end, NOW);
    await capacity.confirmJoined(room('sync'), 'h_a', end, NOW);
    // Joined while the SFU was answering: not in its list, and not gone.
    await capacity.confirmJoined(room('sync'), 'v_new', end, at(31));
    await capacity.syncRoom({
      room: room('sync'),
      kind: 'LIVE_VIEWER',
      present: ['v_in'],
      listedAt: at(30),
      roomEndsAt: end,
      now: at(32),
    });
    const rows = await prisma.sfuSeat.findMany({
      where: { room: room('sync') },
      orderBy: { identity: 'asc' },
    });
    expect(rows.map((r) => [r.identity, r.joinedAt !== null, r.releasedAt !== null])).toEqual([
      ['h_a', true, false],
      ['v_coming', false, false],
      ['v_gone', true, true],
      ['v_in', true, false],
      ['v_new', true, false],
    ]);
    await seats.releaseRoom(room('sync'), at(33));
  });

  it('renewing keeps the seats of who is in the room, and never shortens or revives one', async () => {
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000);
    for (const who of ['v_long', 'v_later', 'v_left', 'v_other']) {
      await capacity.reserve(room('renew'), who, 'LIVE_VIEWER', NOW);
      await capacity.confirmJoined(room('renew'), who, at(100), NOW);
    }
    await capacity.confirmJoined(room('renew'), 'v_later', at(900), NOW);
    await capacity.release(room('renew'), 'v_left', at(10));
    expect(await capacity.renew(room('renew'), [], at(500))).toEqual([]);
    const without = await capacity.renew(room('renew'), ['v_long', 'v_later', 'v_left'], at(500));
    expect(without).toEqual(['v_left']);
    const rows = await prisma.sfuSeat.findMany({
      where: { room: room('renew') },
      orderBy: { identity: 'asc' },
    });
    expect(rows.map((r) => [r.identity, r.expiresAt, r.releasedAt !== null])).toEqual([
      ['v_later', at(900), false],
      ['v_left', at(100), true],
      ['v_long', at(500), false],
      ['v_other', at(100), false],
    ]);
    await seats.releaseRoom(room('renew'), at(33));
  });

  it('a late join confirmation does not revive a seat that already expired', async () => {
    await capacity.reserve(room('late'), 'p_a', 'VIDEOCHAT', NOW);
    const late = new Date(NOW.getTime() + 151_000);
    await capacity.confirmJoined(room('late'), 'p_a', new Date(late.getTime() + 7_200_000), late);
    const row = await prisma.sfuSeat.findFirstOrThrow({ where: { room: room('late') } });
    expect(row.joinedAt).toBeNull();
    expect(await liveUnits(late)).toBe(0);
    await seats.releaseRoom(room('late'), late);
  });

  it('prunes rows that stopped counting more than an hour ago, and keeps the rest', async () => {
    await capacity.reserve(room('prune'), 'p_old', 'VIDEOCHAT', NOW);
    await capacity.release(room('prune'), 'p_old', NOW);
    await capacity.reserve(
      room('prune'),
      'p_live',
      'VIDEOCHAT',
      new Date(NOW.getTime() + 3_600_000),
    );
    await capacity.prune(new Date(NOW.getTime() + 3_700_000));
    const rows = await prisma.sfuSeat.findMany({ where: { room: room('prune') } });
    expect(rows.map((r) => r.identity)).toEqual(['p_live']);
  });

  it('SfuRevocation: a forced removal is recorded, idempotent, expires after the room and prunes', async () => {
    const end = new Date(NOW.getTime() + 60_000);
    await revocations.revoke([{ room: room('rev'), identity: 'p_a' }], end, NOW);
    await revocations.revoke([{ room: room('rev'), identity: 'p_a' }], end, NOW);
    expect(await prisma.sfuRevocation.count({ where: { room: room('rev') } })).toBe(1);
    expect(await revocations.isRevoked(room('rev'), 'p_a', NOW)).toBe(true);
    expect(await revocations.isRevoked(room('rev'), 'p_b', NOW)).toBe(false);
    expect(await revocations.isRevoked(room('other'), 'p_a', NOW)).toBe(false);
    // Ten minutes after the room's end it no longer holds.
    expect(await revocations.isRevoked(room('rev'), 'p_a', new Date(end.getTime() + 600_001))).toBe(
      false,
    );
    await revocations.prune(new Date(end.getTime() + 600_001));
    expect(await prisma.sfuRevocation.count({ where: { room: room('rev') } })).toBe(0);
  });

  it('SfuRevocation joins the transaction of its cause: a rollback leaves no row', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await revocations.revoke([{ room: room('tx'), identity: 'p_a' }], NOW, NOW, tx);
        throw new Error('the cause failed');
      }),
    ).rejects.toThrow('the cause failed');
    expect(await prisma.sfuRevocation.count({ where: { room: room('tx') } })).toBe(0);
  });
});
