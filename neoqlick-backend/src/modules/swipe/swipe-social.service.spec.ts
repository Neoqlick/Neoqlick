import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { SwipeSocialRepository } from './swipe-social.repository.js';
import { SwipeSocialService } from './swipe-social.service.js';

const ADMIN: AuthUser = {
  id: 'admin',
  email: 'admin@neoqlick.test',
  name: 'admin',
  role: 'ADMIN',
};

/** Now's list of cities in memory. */
class FakeRepository {
  cityMap = new Set<string>();

  cities = vi.fn(async () =>
    [...this.cityMap].map((id) => ({
      id,
      countryCode: 'ES',
      name: 'Madrid',
      createdAt: new Date('2026-01-01'),
    })),
  );
  addCity = vi.fn(async (data: { id: string; countryCode: string; name: string }) => {
    if (this.cityMap.has(data.id)) return null;
    this.cityMap.add(data.id);
    return { ...data, createdAt: new Date('2026-01-01') };
  });
  importCities = vi.fn(async (rows: { id: string }[]) => {
    let created = 0;
    for (const { id } of rows) {
      if (!this.cityMap.has(id)) {
        this.cityMap.add(id);
        created += 1;
      }
    }
    return created;
  });
}

function setup() {
  const repository = new FakeRepository();
  const record = vi.fn(async () => undefined);
  const service = new SwipeSocialService(
    repository as unknown as SwipeSocialRepository,
    { record } as unknown as ActivityService,
  );
  return { repository, service, record };
}

describe('cities', () => {
  it('lists them with no stage', async () => {
    const { service, repository } = setup();
    repository.cityMap.add('ES-madrid');
    const { items } = await service.cities();
    expect(items).toEqual([
      { id: 'ES-madrid', countryCode: 'ES', name: 'Madrid', createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(items[0]).not.toHaveProperty('stage');
  });

  it('makes the id from the country and the slug, refuses repeats and names with no letters', async () => {
    const { service, record } = setup();
    await expect(
      service.addCity(ADMIN, { countryCode: 'ES', name: ' Málaga ' }),
    ).resolves.toMatchObject({ id: 'ES-malaga' });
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
    const { service, record } = setup();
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
    const { service, repository, record } = setup();
    repository.cityMap.add('ES-madrid');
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
    expect([...repository.cityMap].toSorted()).toEqual(['ES-madrid', 'ES-sevilla', 'MX-puebla']);
  });
});
