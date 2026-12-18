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
