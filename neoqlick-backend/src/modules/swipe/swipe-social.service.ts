import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ActivityService } from '../activity/activity.service.js';
import type { ImportCitiesInput } from './swipe-social.schemas.js';
import { nowCityId } from './swipe-social.rules.js';
import { SwipeSocialRepository, type CityRow } from './swipe-social.repository.js';

export interface CityView {
  id: string;
  countryCode: string;
  name: string;
  createdAt: string;
}

const toCity = (row: CityRow): CityView => ({
  id: row.id,
  countryCode: row.countryCode,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
});

/** Now's list of cities, which the team curates. Every city on it is open to every member. */
@Injectable()
export class SwipeSocialService {
  constructor(
    private readonly repository: SwipeSocialRepository,
    private readonly activity: ActivityService,
  ) {}

  async cities(): Promise<{ items: CityView[] }> {
    return { items: (await this.repository.cities()).map(toCity) };
  }

  async addCity(actor: AuthUser, input: { countryCode: string; name: string }): Promise<CityView> {
    const id = nowCityId(input.countryCode, input.name);
    if (!id) throw new BadRequestException('The name needs letters or digits');
    const name = input.name.trim();
    const city = await this.repository.addCity({ id, countryCode: input.countryCode, name });
    if (!city) throw new ConflictException('That city is already on the list');
    await this.activity.record(actor, {
      action: 'swipe.social_city',
      targetId: id,
      targetLabel: name,
      details: { change: 'created' },
    });
    return toCity(city);
  }

  async importCities(
    actor: AuthUser,
    input: ImportCitiesInput,
  ): Promise<{ created: number; skipped: number; invalid: number }> {
    const rows = new Map<string, { id: string; countryCode: string; name: string }>();
    let invalid = 0;
    for (const item of input.items) {
      const id = nowCityId(item.countryCode, item.name);
      if (!id) invalid += 1;
      else if (!rows.has(id)) rows.set(id, { id, countryCode: item.countryCode, name: item.name });
    }
    const created = await this.repository.importCities([...rows.values()]);
    const skipped = input.items.length - invalid - created;
    await this.activity.record(actor, {
      action: 'swipe.social_city',
      details: { change: 'imported', created, skipped, invalid },
    });
    return { created, skipped, invalid };
  }
}
