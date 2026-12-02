import { ConflictException, NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { SocialFeatureKey } from '../../config/env.schema.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { SwipeSocialRepository } from './swipe-social.repository.js';
import {
  READY,
  SOCIAL_FEATURES,
  SOCIAL_STAGES,
  type SocialFeature,
  type SocialReady,
  type SocialStage,
} from './swipe-social.rules.js';
import { SWITCH_CACHE_MS, SwipeSocialService } from './swipe-social.service.js';

const user = (id: string, role: 'ADMIN' | 'CLIENT' = 'CLIENT'): AuthUser => ({
  id,
  email: `${id}@neoqlick.test`,
  name: id,
  role,
});
const ADMIN = user('admin', 'ADMIN');
const GUEST = user('guest');
const INVITED = user('invited');

/** The three tables in memory, counting what the service asks. */
class FakeRepository {
  stages: Partial<Record<SocialFeature, SocialStage>> = {};
  cityMap = new Map<string, SocialStage>();
  invited = new Set<string>();
  accounts = new Map<string, string>([
    ['invited', 'invited@neoqlick.test'],
    ['guest', 'guest@neoqlick.test'],
  ]);
  reads = 0;
  /** When set, the next read waits for it (to test a read that overlaps a write). */
  gate: Promise<void> | null = null;

  switches = vi.fn(async () => {
    this.reads += 1;
    const rows = SOCIAL_FEATURES.flatMap((feature) => {
      const stage = this.stages[feature];
      return stage
        ? [{ feature, stage, updatedAt: new Date('2026-01-01'), updatedById: null }]
        : [];
    });
    const gate = this.gate;
    this.gate = null;
    if (gate) await gate;
    return rows;
  });
  cityStages = vi.fn(async () => [...this.cityMap].map(([id, stage]) => ({ id, stage })));
  setStage = vi.fn(async (feature: SocialFeature, stage: SocialStage, byId: string) => {
    const previous = this.stages[feature] ?? 'OFF';
    this.stages[feature] = stage;
    return {
      previous,
      row: { feature, stage, updatedAt: new Date('2026-01-02'), updatedById: byId },
    };
  });
  invitedTo = vi.fn(async (userId: string) =>
    SOCIAL_FEATURES.filter((feature) => this.invited.has(`${userId}:${feature}`)),
  );
  userIdByEmail = vi.fn(async (email: string) => {
    for (const [id, mail] of this.accounts) if (mail === email) return id;
    return null;
  });
  userExists = vi.fn(async (id: string) => this.accounts.has(id));
  addInvite = vi.fn(async (userId: string, feature: SocialFeature) => {
    const key = `${userId}:${feature}`;
    const isNew = !this.invited.has(key);
    this.invited.add(key);
    return isNew;
  });
  removeInvite = vi.fn(async (userId: string, feature: SocialFeature) =>
    this.invited.delete(`${userId}:${feature}`),
  );
  setCityStage = vi.fn(async (id: string, stage: SocialStage) => {
    const previous = this.cityMap.get(id);
    if (!previous) return null;
    this.cityMap.set(id, stage);
    return {
      previous,
      row: { id, countryCode: 'ES', name: 'Madrid', stage, createdAt: new Date('2026-01-01') },
    };
  });
  addCity = vi.fn(async (data: { id: string; countryCode: string; name: string }) => {
    if (this.cityMap.has(data.id)) return null;
    this.cityMap.set(data.id, 'OFF');
    return { ...data, stage: 'OFF' as const, createdAt: new Date('2026-01-01') };
  });
  importCities = vi.fn(async (rows: { id: string }[]) => {
    let created = 0;
    for (const { id } of rows) {
      if (!this.cityMap.has(id)) {
        this.cityMap.set(id, 'OFF');
        created += 1;
      }
    }
    return created;
  });
  cities = vi.fn(async () =>
    [...this.cityMap].map(([id, stage]) => ({
      id,
      countryCode: 'ES',
      name: 'Madrid',
      stage,
      createdAt: new Date('2026-01-01'),
    })),
  );
}

function setup(options: {
  ready?: SocialReady;
  kill?: SocialFeatureKey[];
  ok?: SocialFeatureKey[];
}) {
  const repository = new FakeRepository();
  const config = {
    socialKill: options.kill ?? [],
    socialLaunchOk: options.ok ?? ['flash', 'now', 'live'],
  } as unknown as AppConfigService;
  const record = vi.fn(async () => undefined);
  const service = new SwipeSocialService(
    repository as unknown as SwipeSocialRepository,
    config,
    { record } as unknown as ActivityService,
    options.ready ?? { flash: true, now: true, live: true },
  );
  return { repository, service, record };
}

const failing = () => {
  const { repository, service } = setup({ ready: { flash: false, now: false, live: false } });
  for (const name of ['switches', 'cityStages', 'invitedTo'] as const) {
    repository[name].mockRejectedValue(new Error('database down'));
  }
  return { repository, service };
};

describe('what needs no database', () => {
  it('answers GET /swipe/me for a feature that is not ready without a single query', async () => {
    const { repository, service } = failing();
    expect(await service.social(GUEST)).toEqual({ flash: false, now: false, live: false });
    expect(await service.social(ADMIN)).toEqual({ flash: false, now: false, live: false });
    expect(await service.isOn('FLASH', GUEST)).toBe(false);
    expect(repository.switches).not.toHaveBeenCalled();
    expect(repository.cityStages).not.toHaveBeenCalled();
    expect(repository.invitedTo).not.toHaveBeenCalled();
  });

  it('does the same for features killed at boot', async () => {
    const { repository, service } = setup({ kill: ['flash', 'now', 'live'] });
    repository.switches.mockRejectedValue(new Error('database down'));
    expect(await service.social(GUEST)).toEqual({ flash: false, now: false, live: false });
    expect(repository.switches).not.toHaveBeenCalled();
  });
});

describe('the launch confirmation', () => {
  it('keeps INVITED and EVERYONE at TEAM until the feature is confirmed', async () => {
    const { service, repository } = setup({ ok: [] });
    repository.stages.FLASH = 'EVERYONE';
    repository.stages.NOW = 'INVITED';
    repository.cityMap.set('ES-madrid', 'EVERYONE');
    repository.invited.add('invited:FLASH');
    repository.invited.add('invited:NOW');
    expect(await service.social(ADMIN)).toEqual({ flash: true, now: true, live: false });
    expect(await service.social(GUEST)).toEqual({ flash: false, now: false, live: false });
    expect(await service.social(INVITED)).toEqual({ flash: false, now: false, live: false });
    expect((await service.switches()).items[0]).toMatchObject({
      stage: 'EVERYONE',
      effectiveStage: 'TEAM',
      launchConfirmed: false,
    });
  });
});

describe('the READY flags in code', () => {
  it('marks Flash, Now and Live ready once shipped', () => {
    expect(READY).toEqual({ flash: true, now: true, live: true });
  });
});

describe('the stage of Flash', () => {
  const expected: Record<SocialStage, { admin: boolean; invited: boolean; guest: boolean }> = {
    OFF: { admin: false, invited: false, guest: false },
    TEAM: { admin: true, invited: false, guest: false },
    INVITED: { admin: true, invited: true, guest: false },
    EVERYONE: { admin: true, invited: true, guest: true },
  };

  it('is off for everybody when there is no row', async () => {
    const { service } = setup({});
    for (const who of [ADMIN, INVITED, GUEST]) {
      expect(await service.social(who)).toEqual({ flash: false, now: false, live: false });
    }
  });

  it.each(SOCIAL_STAGES)('at %s lets in exactly who the spec says', async (stage) => {
    const { service, repository } = setup({});
    repository.stages.FLASH = stage;
    repository.invited.add('invited:FLASH');
    expect(await service.isOn('FLASH', ADMIN)).toBe(expected[stage].admin);
    expect(await service.isOn('FLASH', INVITED)).toBe(expected[stage].invited);
    expect(await service.isOn('FLASH', GUEST)).toBe(expected[stage].guest);
  });

  it('does not let an invitation to Now in for Flash', async () => {
    const { service, repository } = setup({});
    repository.stages.FLASH = 'INVITED';
    repository.invited.add('invited:NOW');
    expect(await service.isOn('FLASH', INVITED)).toBe(false);
  });

  it('is off while READY is false, even with EVERYONE stored in the table', async () => {
    const { service, repository } = setup({ ready: { flash: false, now: false, live: false } });
    repository.stages.FLASH = 'EVERYONE';
    repository.stages.NOW = 'EVERYONE';
    repository.stages.LIVE = 'EVERYONE';
    repository.cityMap.set('ES-madrid', 'EVERYONE');
    expect(await service.social(ADMIN)).toEqual({ flash: false, now: false, live: false });
    expect(await service.social(GUEST)).toEqual({ flash: false, now: false, live: false });
  });

  it('is off for a feature in SWIPE_SOCIAL_KILL, whatever the table says, and only that one', async () => {
    const { service, repository } = setup({ kill: ['flash'] });
    repository.stages.FLASH = 'EVERYONE';
    repository.stages.NOW = 'EVERYONE';
    repository.cityMap.set('ES-madrid', 'EVERYONE');
    expect(await service.social(GUEST)).toEqual({ flash: false, now: true, live: false });
  });

  it('asks the invitations only when the stage is INVITED and the caller is not on the team', async () => {
    const open = setup({});
    open.repository.stages.FLASH = 'EVERYONE';
    await open.service.social(GUEST);
    expect(open.repository.invitedTo).not.toHaveBeenCalled();
    const { service, repository } = setup({});
    repository.stages.FLASH = 'INVITED';
    await service.social(ADMIN);
    expect(repository.invitedTo).not.toHaveBeenCalled();
    await service.social(GUEST);
    expect(repository.invitedTo).toHaveBeenCalledOnce();
  });
});

describe('the stage of Now: the ceiling over the cities', () => {
  const combos = SOCIAL_STAGES.flatMap((ceiling) =>
    SOCIAL_STAGES.map((city) => [ceiling, city] as const),
  );

  it.each(combos)(
    'with the ceiling at %s and a city at %s, the lower one applies',
    async (ceiling, city) => {
      const { service, repository } = setup({});
      repository.stages.NOW = ceiling;
      repository.cityMap.set('ES-madrid', city);
      const lower =
        SOCIAL_STAGES[Math.min(SOCIAL_STAGES.indexOf(ceiling), SOCIAL_STAGES.indexOf(city))];
      expect((await service.social(GUEST)).now).toBe(lower === 'EVERYONE');
      expect((await service.social(ADMIN)).now).toBe(lower !== 'OFF');
    },
  );

  it('is off in a city that is not on the list and with no cities at all', async () => {
    const { service, repository } = setup({});
    repository.stages.NOW = 'EVERYONE';
    expect((await service.social(ADMIN)).now).toBe(false);
  });

  it('is on for the caller when any city lets them in', async () => {
    const { service, repository } = setup({});
    repository.stages.NOW = 'EVERYONE';
    repository.cityMap.set('ES-madrid', 'OFF');
    repository.cityMap.set('ES-sevilla', 'EVERYONE');
    expect((await service.social(GUEST)).now).toBe(true);
  });

  it('takes the invitations to Now by feature, not by city', async () => {
    const { service, repository } = setup({});
    repository.stages.NOW = 'EVERYONE';
    repository.cityMap.set('ES-madrid', 'INVITED');
    repository.invited.add('invited:NOW');
    expect((await service.social(INVITED)).now).toBe(true);
    expect((await service.social(GUEST)).now).toBe(false);
  });
});

describe('setting a stage', () => {
  it('refuses every stage above OFF with 409 NOT_READY while the flag is false', async () => {
    const { service, repository } = setup({
      ready: { flash: false, now: false, live: false },
      ok: ['flash', 'now', 'live'],
    });
    for (const stage of ['TEAM', 'INVITED', 'EVERYONE'] as const) {
      for (const feature of SOCIAL_FEATURES) {
        const error = await service.setStage(ADMIN, feature, stage).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'NOT_READY' });
      }
    }
    await expect(service.setCityStage(ADMIN, 'ES-madrid', 'TEAM')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(repository.setStage).not.toHaveBeenCalled();
  });

  it('always lets the team put a feature back to OFF', async () => {
    const { service, repository, record } = setup({
      ready: { flash: false, now: false, live: false },
      kill: ['flash'],
    });
    repository.stages.FLASH = 'EVERYONE';
    const view = await service.setStage(ADMIN, 'FLASH', 'OFF');
    expect(view).toMatchObject({ stage: 'OFF', effectiveStage: 'OFF', ready: false, killed: true });
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_switch',
      targetId: 'FLASH',
      targetLabel: 'FLASH',
      details: { feature: 'FLASH', from: 'EVERYONE', to: 'OFF' },
    });
  });

  it('lets TEAM through without the launch confirmation, but not INVITED or EVERYONE', async () => {
    const { service, repository } = setup({ ok: [] });
    await expect(service.setStage(ADMIN, 'FLASH', 'TEAM')).resolves.toMatchObject({
      stage: 'TEAM',
    });
    for (const stage of ['INVITED', 'EVERYONE'] as const) {
      const error = await service.setStage(ADMIN, 'FLASH', stage).catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'LAUNCH_NOT_CONFIRMED',
      });
    }
    expect(repository.stages.FLASH).toBe('TEAM');
  });

  it('asks the confirmation for the feature itself, not for the other one', async () => {
    const { service } = setup({ ok: ['now'] });
    await expect(service.setStage(ADMIN, 'FLASH', 'EVERYONE')).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.setStage(ADMIN, 'NOW', 'EVERYONE')).resolves.toMatchObject({
      stage: 'EVERYONE',
    });
  });

  it('allows INVITED and EVERYONE once the feature is listed in the launch variable', async () => {
    const { service } = setup({ ok: ['flash'] });
    await expect(service.setStage(ADMIN, 'FLASH', 'INVITED')).resolves.toMatchObject({
      stage: 'INVITED',
      launchConfirmed: true,
    });
    await expect(service.setStage(ADMIN, 'FLASH', 'EVERYONE')).resolves.toMatchObject({
      stage: 'EVERYONE',
    });
  });

  it('refuses a stage above OFF for a killed feature with 409 KILLED', async () => {
    const { service } = setup({ kill: ['flash'], ok: ['flash'] });
    const error = await service.setStage(ADMIN, 'FLASH', 'TEAM').catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'KILLED' });
  });

  it('gates a city like its feature: not ready, then not confirmed', async () => {
    const { service, repository } = setup({ ready: { flash: true, now: false, live: false } });
    repository.cityMap.set('ES-madrid', 'OFF');
    await expect(service.setCityStage(ADMIN, 'ES-madrid', 'TEAM')).rejects.toBeInstanceOf(
      ConflictException,
    );
    const open = setup({ ok: [] });
    open.repository.cityMap.set('ES-madrid', 'OFF');
    await expect(open.service.setCityStage(ADMIN, 'ES-madrid', 'EVERYONE')).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(open.service.setCityStage(ADMIN, 'ES-madrid', 'TEAM')).resolves.toMatchObject({
      stage: 'TEAM',
    });
    await expect(open.service.setCityStage(ADMIN, 'ES-nowhere', 'OFF')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('the 5-second cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads once inside 5 seconds and again after them', async () => {
    const { service, repository } = setup({});
    repository.stages.FLASH = 'EVERYONE';
    await service.social(GUEST);
    await service.social(GUEST);
    expect(repository.reads).toBe(1);
    vi.advanceTimersByTime(SWITCH_CACHE_MS - 1);
    await service.social(GUEST);
    expect(repository.reads).toBe(1);
    vi.advanceTimersByTime(2);
    await service.social(GUEST);
    expect(repository.reads).toBe(2);
  });

  it('shares one read between simultaneous callers', async () => {
    const { service, repository } = setup({});
    await Promise.all([service.social(GUEST), service.social(ADMIN), service.social(INVITED)]);
    expect(repository.reads).toBe(1);
  });

  it('does not see a change made behind its back for up to 5 seconds', async () => {
    const { service, repository } = setup({});
    repository.stages.FLASH = 'EVERYONE';
    expect((await service.social(GUEST)).flash).toBe(true);
    repository.stages.FLASH = 'OFF';
    expect((await service.social(GUEST)).flash).toBe(true);
    vi.advanceTimersByTime(SWITCH_CACHE_MS);
    expect((await service.social(GUEST)).flash).toBe(false);
  });

  it('drops it on every write: OFF takes effect at once', async () => {
    const { service } = setup({ ok: ['flash'] });
    await service.setStage(ADMIN, 'FLASH', 'EVERYONE');
    expect((await service.social(GUEST)).flash).toBe(true);
    await service.setStage(ADMIN, 'FLASH', 'OFF');
    expect((await service.social(GUEST)).flash).toBe(false);
  });

  it('drops it when a city is added or its stage changes', async () => {
    const { service, repository } = setup({ ok: ['now'] });
    repository.stages.NOW = 'EVERYONE';
    expect((await service.social(GUEST)).now).toBe(false);
    expect(repository.reads).toBe(1);
    await service.addCity(ADMIN, { countryCode: 'ES', name: 'Madrid' });
    expect((await service.social(GUEST)).now).toBe(false);
    expect(repository.reads).toBe(2);
    await service.setCityStage(ADMIN, 'ES-madrid', 'EVERYONE');
    expect((await service.social(GUEST)).now).toBe(true);
    expect(repository.reads).toBe(3);
  });

  it('reads the invitations every time: a new one counts at once', async () => {
    const { service, repository } = setup({});
    repository.stages.FLASH = 'INVITED';
    expect((await service.social(GUEST)).flash).toBe(false);
    await service.invite(ADMIN, { feature: 'FLASH', userId: 'guest' });
    expect((await service.social(GUEST)).flash).toBe(true);
    await service.uninvite(ADMIN, 'guest', 'FLASH');
    expect((await service.social(GUEST)).flash).toBe(false);
  });

  it('does not keep a read that started before a write and finished after it', async () => {
    const { service, repository } = setup({ ok: ['flash'] });
    repository.stages.FLASH = 'EVERYONE';
    let release!: () => void;
    repository.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stale = service.social(GUEST);
    await vi.advanceTimersByTimeAsync(0);
    await service.setStage(ADMIN, 'FLASH', 'OFF');
    release();
    await stale;
    expect((await service.social(GUEST)).flash).toBe(false);
  });

  it('ends on the last stage written when changes come at the same time', async () => {
    const { service, repository, record } = setup({ ok: ['flash'] });
    await Promise.all([
      service.setStage(ADMIN, 'FLASH', 'EVERYONE'),
      service.setStage(ADMIN, 'FLASH', 'TEAM'),
      service.setStage(ADMIN, 'FLASH', 'INVITED'),
    ]);
    const stored = repository.stages.FLASH;
    expect(await service.isOn('FLASH', GUEST)).toBe(stored === 'EVERYONE');
    expect(record).toHaveBeenCalledTimes(3);
  });
});

describe('invitations', () => {
  it('invites by account id or by email, once, and logs only the first time', async () => {
    const { service, repository, record } = setup({});
    await expect(service.invite(ADMIN, { feature: 'FLASH', userId: 'guest' })).resolves.toEqual({
      userId: 'guest',
      feature: 'FLASH',
      created: true,
    });
    await expect(
      service.invite(ADMIN, { feature: 'FLASH', email: 'guest@neoqlick.test' }),
    ).resolves.toMatchObject({ userId: 'guest', created: false });
    expect(repository.invited.has('guest:FLASH')).toBe(true);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_invite',
      targetId: 'guest',
      details: { feature: 'FLASH', change: 'added' },
    });
  });

  it('answers 404 for an account that does not exist', async () => {
    const { service, record } = setup({});
    await expect(
      service.invite(ADMIN, { feature: 'NOW', email: 'nobody@neoqlick.test' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.invite(ADMIN, { feature: 'NOW', userId: 'ghost' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(record).not.toHaveBeenCalled();
  });

  it('removes an invitation and logs it, and answers 404 for one that is not there', async () => {
    const { service, repository, record } = setup({});
    repository.invited.add('guest:NOW');
    await service.uninvite(ADMIN, 'guest', 'NOW');
    expect(repository.invited.size).toBe(0);
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_invite',
      targetId: 'guest',
      details: { feature: 'NOW', change: 'removed' },
    });
    await expect(service.uninvite(ADMIN, 'guest', 'NOW')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('cities', () => {
  it('makes the id from the country and the slug, refuses repeats and names with no letters', async () => {
    const { service, record } = setup({});
    await expect(
      service.addCity(ADMIN, { countryCode: 'ES', name: ' Málaga ' }),
    ).resolves.toMatchObject({ id: 'ES-malaga', stage: 'OFF' });
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_city',
      targetId: 'ES-malaga',
      targetLabel: 'Málaga',
      details: { change: 'created' },
    });
    await expect(
      service.addCity(ADMIN, { countryCode: 'ES', name: 'Malaga' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addCity(ADMIN, { countryCode: 'ES', name: '!!' })).rejects.toThrow(
      'The name needs letters or digits',
    );
  });

  it('counts names with no letters apart from repeats', async () => {
    const { service, record } = setup({});
    const result = await service.importCities(ADMIN, {
      items: [
        { countryCode: 'ES', name: 'Vigo' },
        { countryCode: 'ES', name: '!!' },
        { countryCode: 'ES', name: 'vigo' },
      ],
    });
    expect(result).toEqual({ created: 1, skipped: 1, invalid: 1 });
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_city',
      details: { change: 'imported', created: 1, skipped: 1, invalid: 1 },
    });
  });

  it('imports a list once: repeats inside it and cities already there are skipped', async () => {
    const { service, repository, record } = setup({});
    repository.cityMap.set('ES-madrid', 'OFF');
    const result = await service.importCities(ADMIN, {
      items: [
        { countryCode: 'ES', name: 'Madrid' },
        { countryCode: 'ES', name: 'Sevilla' },
        { countryCode: 'ES', name: 'sevilla' },
        { countryCode: 'MX', name: 'Puebla' },
      ],
    });
    expect(result).toEqual({ created: 2, skipped: 2, invalid: 0 });
    expect(record).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.social_city',
      details: { change: 'imported', created: 2, skipped: 2, invalid: 0 },
    });
    expect([...repository.cityMap.keys()].toSorted()).toEqual([
      'ES-madrid',
      'ES-sevilla',
      'MX-puebla',
    ]);
  });
});
