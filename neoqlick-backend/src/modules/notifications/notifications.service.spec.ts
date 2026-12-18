import { describe, expect, it, vi } from 'vitest';
import type { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';

const people = { missing: false };
vi.mock('../adult/pair-lock.js', () => ({
  lockPair: vi.fn(async () => undefined),
  lockAccounts: vi.fn(async () => !people.missing),
}));

const ME = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-18T10:00:00Z');

function setup(
  options: {
    blocked?: boolean;
    centre?: boolean;
    unread?: { id: string; data: unknown } | null;
    fail?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const repository = {
    transaction: vi.fn(async (work: (db: unknown) => Promise<unknown>) => {
      if (options.fail) throw new Error('database is down');
      return work({});
    }),
    blockedBetween: vi.fn(async () => options.blocked ?? false),
    centreChoice: vi.fn(async () => options.centre),
    lockGroup: vi.fn(async () => void calls.push('lock')),
    unreadInGroup: vi.fn(async () => options.unread ?? null),
    refresh: vi.fn(async (_db: unknown, id: string) => ({ id })),
    insert: vi.fn(async () => ({ id: 'new' })),
    trim: vi.fn(async () => 0),
    settingsOf: vi.fn(async () => ({ timeZone: 'Europe/Madrid' })),
    reservePush: vi.fn(async () => true),
    releasePush: vi.fn(async () => undefined),
  };
  const service = new NotificationsService(repository as unknown as NotificationsRepository);
  return { service, repository, calls };
}

const message = {
  userId: ME,
  app: 'CRUISING' as const,
  kind: 'MESSAGE',
  actorId: THEM,
  data: { conversationId: CONVERSATION },
  now: NOW,
};

describe('NotificationsService.create', () => {
  it('writes an entry that expires in 30 days and trims to 200', async () => {
    const { service, repository } = setup();
    expect(await service.create(message)).toEqual({ outcome: 'created', id: 'new' });
    expect(repository.insert).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        userId: ME,
        actorId: THEM,
        groupKey: `message:${CONVERSATION}`,
        createdAt: NOW,
        expiresAt: new Date('2027-01-17T10:00:00Z'),
      }),
    );
    expect(repository.trim).toHaveBeenCalledWith({}, ME, 200);
  });

  it('folds into the unread entry of the group instead of adding one', async () => {
    const { service, repository } = setup({ unread: { id: 'old', data: {} } });
    expect(await service.create(message)).toEqual({ outcome: 'folded', id: 'old' });
    expect(repository.insert).not.toHaveBeenCalled();
    expect(repository.refresh).toHaveBeenCalledWith(
      {},
      'old',
      expect.objectContaining({ actorId: THEM, createdAt: NOW }),
    );
  });

  it('adds up the count of a counted kind', async () => {
    const { service, repository } = setup({ unread: { id: 'old', data: { count: 2 } } });
    await service.create({
      userId: ME,
      app: 'CRUISING',
      kind: 'WINK',
      data: { count: 1 },
      now: NOW,
    });
    expect(repository.refresh).toHaveBeenCalledWith(
      {},
      'old',
      expect.objectContaining({ data: { count: 3 }, actorId: null }),
    );
  });

  it('writes nothing when one blocked the other', async () => {
    const { service, repository } = setup({ blocked: true });
    expect(await service.create(message)).toEqual({ outcome: 'skipped', reason: 'blocked' });
    expect(repository.insert).not.toHaveBeenCalled();
    expect(repository.refresh).not.toHaveBeenCalled();
  });

  it('does not look for a block when there is no actor', async () => {
    const { service, repository } = setup();
    await service.create({ userId: ME, app: 'CRUISING', kind: 'MEDIA_REMOVED', now: NOW });
    expect(repository.blockedBetween).not.toHaveBeenCalled();
  });

  it('writes nothing when the person turned the centre off for the kind, except a mandatory kind', async () => {
    const off = setup({ centre: false });
    expect(await off.service.create(message)).toEqual({ outcome: 'skipped', reason: 'centre-off' });
    expect(off.repository.insert).not.toHaveBeenCalled();
    const mandatory = setup({ centre: false });
    const result = await mandatory.service.create({
      userId: ME,
      app: 'CRUISING',
      kind: 'MEDIA_REMOVED',
      now: NOW,
    });
    expect(result.outcome).toBe('created');
    expect(mandatory.repository.centreChoice).not.toHaveBeenCalled();
  });

  it('refuses an unknown kind, a kind of another app, a foreign field, a text and a bad actor', async () => {
    const { service, repository } = setup();
    const refused = { outcome: 'skipped', reason: 'invalid' };
    expect(await service.create({ ...message, kind: 'NOPE' })).toEqual(refused);
    expect(await service.create({ ...message, app: 'SWIPE', kind: 'WINK' })).toEqual(refused);
    expect(
      await service.create({ ...message, data: { conversationId: CONVERSATION, text: 'hi' } }),
    ).toEqual(refused);
    expect(await service.create({ ...message, data: { conversationId: 'Ana says hi' } })).toEqual(
      refused,
    );
    // An actor on a kind that names nobody, and a person as their own actor.
    expect(
      await service.create({
        userId: ME,
        app: 'CRUISING',
        kind: 'WINK',
        actorId: THEM,
        data: { count: 1 },
      }),
    ).toEqual(refused);
    expect(await service.create({ ...message, actorId: ME })).toEqual(refused);
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it('skips, without a failure, when one of the accounts no longer exists', async () => {
    const { service, repository } = setup();
    people.missing = true;
    try {
      expect(await service.create(message)).toEqual({ outcome: 'skipped', reason: 'missing' });
      expect(
        await service.create({ userId: ME, app: 'CRUISING', kind: 'MEDIA_REMOVED', now: NOW }),
      ).toEqual({ outcome: 'skipped', reason: 'missing' });
    } finally {
      people.missing = false;
    }
    expect(repository.insert).not.toHaveBeenCalled();
    expect(repository.blockedBetween).not.toHaveBeenCalled();
  });

  it('refuses a required actor that is missing, and allows an optional one to be', async () => {
    const { service } = setup();
    expect(await service.create({ ...message, actorId: null })).toEqual({
      outcome: 'skipped',
      reason: 'invalid',
    });
    const meetup = { userId: ME, app: 'CRUISING' as const, kind: 'MEETUP_CANCELLED', now: NOW };
    const data = { meetupId: CONVERSATION };
    expect((await service.create({ ...meetup, data })).outcome).toBe('created');
    expect((await service.create({ ...meetup, data, actorId: THEM })).outcome).toBe('created');
  });

  it('never throws: a failure is reported as skipped', async () => {
    const { service } = setup({ fail: true });
    expect(await service.create(message)).toEqual({ outcome: 'skipped', reason: 'failed' });
  });

  it('takes the group lock before reading the unread entry', async () => {
    const { service, repository, calls } = setup();
    repository.unreadInGroup.mockImplementation(async () => {
      calls.push('read');
      return null;
    });
    await service.create(message);
    expect(calls).toEqual(['lock', 'read']);
  });
});

describe('the day counter', () => {
  it("reserves on the person's local day and gives it back", async () => {
    const { service, repository } = setup();
    // 23:30 UTC is already the 19th in Madrid.
    const late = new Date('2026-12-18T23:30:00Z');
    const day = await service.reservePush(ME, late);
    expect(day).toBe('2026-12-19');
    expect(repository.reservePush).toHaveBeenCalledWith(ME, '2026-12-19');
    await service.releasePush(ME, day!);
    expect(repository.releasePush).toHaveBeenCalledWith(ME, '2026-12-19');
  });

  it('gives no day when the limit is reached', async () => {
    const { service, repository } = setup();
    repository.reservePush.mockResolvedValue(false);
    expect(await service.reservePush(ME, NOW)).toBeNull();
  });

  it('counts by the UTC day when no zone was ever sent', async () => {
    const { service, repository } = setup();
    const late = new Date('2026-12-18T23:30:00Z');
    repository.settingsOf.mockResolvedValue(null as never);
    expect(await service.reservePush(ME, late)).toBe('2026-12-18');
    repository.settingsOf.mockResolvedValue({ timeZone: null } as never);
    expect(await service.reservePush(ME, late)).toBe('2026-12-18');
  });
});
