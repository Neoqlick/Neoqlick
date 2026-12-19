import { describe, expect, it, vi } from 'vitest';

const order: string[] = [];
vi.mock('../adult/pair-lock.js', () => ({
  lockPair: vi.fn(() => {
    order.push('pair');
    return Promise.resolve();
  }),
  lockAccounts: vi.fn(() => {
    order.push('accounts');
    return Promise.resolve(true);
  }),
}));

const { CallsService } = await import('./calls.service.js');

const T0 = new Date('2026-12-18T10:00:00.000Z');
const row = {
  id: '33333333-3333-4333-8333-333333333333',
  app: 'SWIPE',
  callerId: '11111111-1111-4111-8111-111111111111',
  calleeId: '22222222-2222-4222-8222-222222222222',
  tieId: '44444444-4444-4444-8444-444444444444',
  state: 'RINGING',
  endReason: null,
  endedBy: null,
  createdAt: T0,
  ringExpiresAt: new Date(T0.getTime() + 30_000),
  answeredAt: null,
  endedAt: null,
  callerClosedAt: null,
  expiresAt: new Date(T0.getTime() + 86_400_000),
};

const step =
  <T>(name: string, value: T) =>
  () => {
    order.push(name);
    return Promise.resolve(value);
  };

function setup(applied: boolean) {
  const person = {
    active: true,
    callsOn: true,
    profile: { termsVersion: 't', name: 'n', suspended: false },
  };
  const repo = {
    find: vi.fn().mockResolvedValue(row),
    transaction: (work: (db: unknown) => Promise<unknown>) => work({}),
    lockPersons: vi.fn(step('persons', undefined)),
    blockerOf: vi.fn(step('block', null)),
    personOf: vi.fn(step('person', person)),
    tieOf: vi.fn(step('tie', { a: row.callerId, b: row.calleeId })),
    lockRow: vi.fn(step('row', row)),
    applyPatch: vi.fn(step('patch', applied)),
  };
  const media = {
    available: true,
    reserve: vi.fn(step('capacity', true)),
    revoke: vi.fn(),
  };
  const service = new CallsService(
    repo as never,
    {} as never,
    {} as never,
    { blocked: { subscribe: vi.fn() }, onBeforeDeletion: vi.fn() } as never,
    {} as never,
    {} as never,
    media as never,
    {} as never,
    { isTest: true } as never,
    {} as never,
    {} as never,
    { register: vi.fn() } as never,
  );
  return { service, repo, media };
}

describe('the order of the locks of a transition', () => {
  it('takes the pair, the accounts, the persons, the facts, the call row and last the capacity lock', async () => {
    order.length = 0;
    const { service } = setup(true);
    await service.transition(row.id, { type: 'ACCEPT' }, row.calleeId, T0, { roomReady: true });
    const locks = order.filter((name) =>
      ['pair', 'accounts', 'persons', 'block', 'tie', 'row', 'capacity', 'patch'].includes(name),
    );
    expect([...new Set(locks)]).toEqual([
      'pair',
      'accounts',
      'persons',
      'block',
      'tie',
      'row',
      'capacity',
      'patch',
    ]);
  });

  it('throws, and so rolls the seats back, when the guarded patch finds the row changed', async () => {
    order.length = 0;
    const { service } = setup(false);
    await expect(
      service.transition(row.id, { type: 'ACCEPT' }, row.calleeId, T0, { roomReady: true }),
    ).rejects.toThrow('changed under its own lock');
  });

  it('forgets whom a ring timer would tell when the timer itself fails', async () => {
    const { service, repo } = setup(true);
    repo.find.mockRejectedValue(new Error('database down'));
    const kept = (service as unknown as { ringCallers: Map<string, unknown> }).ringCallers;
    kept.set(row.id, { callerId: row.callerId, app: 'SWIPE' });
    expect(await service.onRingTimer(row.id, T0)).toBeNull();
    expect(kept.size).toBe(0);
  });
});
