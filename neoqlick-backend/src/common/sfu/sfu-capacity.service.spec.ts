import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { SfuCapacityService } from './sfu-capacity.service.js';
import type { SfuSeatRepository } from './sfu-seat.repository.js';
import { SfuRevocationService } from './sfu-revocation.service.js';
import type { SfuRevocationRepository } from './sfu-revocation.repository.js';

const NOW = new Date('2026-12-18T10:00:00Z');

function setup(decision: 'admit' | 'rejoin' | 'full') {
  const seats = { admit: vi.fn(async () => decision), prune: vi.fn(async () => 0) };
  const service = new SfuCapacityService(
    { sfuBudgetUnits: 200 } as unknown as AppConfigService,
    seats as unknown as SfuSeatRepository,
  );
  return { seats, service };
}

describe('SfuCapacityService.reserve', () => {
  it('asks with the configured budget and a seat that outlives its 120 s token by 30 s', async () => {
    const t = setup('admit');
    expect(await t.service.reserve('ac_1', 'p_a', 'VIDEOCHAT', NOW)).toBe(true);
    expect(t.seats.admit).toHaveBeenCalledWith({
      room: 'ac_1',
      identity: 'p_a',
      kind: 'VIDEOCHAT',
      now: NOW,
      budget: 200,
      expiresAt: new Date(NOW.getTime() + 150_000),
    });
  });

  it('a rejoin is a seat, a full budget is not', async () => {
    expect(await setup('rejoin').service.reserve('r', 'i', 'LIVE_VIEWER', NOW)).toBe(true);
    expect(await setup('full').service.reserve('r', 'i', 'LIVE_VIEWER', NOW)).toBe(false);
  });

  it('prunes rows that stopped counting an hour ago', async () => {
    const t = setup('admit');
    await t.service.prune(NOW);
    expect(t.seats.prune).toHaveBeenCalledWith(new Date(NOW.getTime() - 3_600_000));
  });
});

describe('SfuRevocationService.revoke', () => {
  it('keeps a revocation until ten minutes after the room ends', async () => {
    const repo = { revoke: vi.fn(async () => undefined) };
    const service = new SfuRevocationService(repo as unknown as SfuRevocationRepository);
    const end = new Date(NOW.getTime() + 7_200_000);
    await service.revoke([{ room: 'ac_1', identity: 'p_a' }], end, NOW);
    expect(repo.revoke).toHaveBeenCalledWith(
      [{ room: 'ac_1', identity: 'p_a' }],
      new Date(end.getTime() + 600_000),
      NOW,
      undefined,
    );
  });
});

const setupAll = (decisions: Array<'admit' | 'rejoin'> | 'full') => {
  const seats = { admitAll: vi.fn(async () => decisions) };
  const service = new SfuCapacityService(
    { sfuBudgetUnits: 200 } as unknown as AppConfigService,
    seats as unknown as SfuSeatRepository,
  );
  return { seats, service };
};

describe('SfuCapacityService.reserveAll', () => {
  it('asks for every person in one admission with the same budget and expiry', async () => {
    const t = setupAll(['admit', 'admit']);
    expect(await t.service.reserveAll('ac_1', ['p_a', 'p_b'], 'CALL', NOW)).toBe(true);
    const asked = (
      t.seats.admitAll.mock.calls as unknown as Array<[Array<Record<string, unknown>>]>
    )[0]![0];
    expect(asked.map((seat) => seat.identity)).toEqual(['p_a', 'p_b']);
    expect(asked.every((seat) => seat.kind === 'CALL' && seat.budget === 200)).toBe(true);
    expect(asked[0]!.expiresAt).toEqual(new Date(NOW.getTime() + 150_000));
  });

  it('is false when the pair does not fit, and true for a rejoin', async () => {
    expect(await setupAll('full').service.reserveAll('r', ['a', 'b'], 'CALL', NOW)).toBe(false);
    expect(
      await setupAll(['rejoin', 'rejoin']).service.reserveAll('r', ['a', 'b'], 'CALL', NOW),
    ).toBe(true);
  });
});

describe('SfuCapacityService.changeKind', () => {
  it('asks the repository with the budget and the seat expiry, and passes its answer on', async () => {
    const seats = { changeKind: vi.fn(async () => 'full' as const) };
    const service = new SfuCapacityService(
      { sfuBudgetUnits: 200 } as unknown as AppConfigService,
      seats as unknown as SfuSeatRepository,
    );
    expect(
      await service.changeKind('room', 'v_a', 'LIVE_PUBLISHER', {
        createIfMissing: true,
        now: NOW,
      }),
    ).toBe('full');
    expect(seats.changeKind).toHaveBeenCalledWith(
      {
        room: 'room',
        identity: 'v_a',
        kind: 'LIVE_PUBLISHER',
        now: NOW,
        budget: 200,
        expiresAt: new Date(NOW.getTime() + 150_000),
      },
      { createIfMissing: true },
      undefined,
    );
  });
});
