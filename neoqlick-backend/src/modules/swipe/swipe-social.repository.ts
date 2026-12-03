import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../common/unique-violation.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface CityRow {
  id: string;
  countryCode: string;
  name: string;
  createdAt: Date;
}

/** Now's list of cities. */
@Injectable()
export class SwipeSocialRepository {
  constructor(private readonly prisma: PrismaService) {}

  async cities(): Promise<CityRow[]> {
    return this.prisma.swipeNowCity.findMany({
      orderBy: [{ countryCode: 'asc' }, { name: 'asc' }],
    });
  }

  /** The new city, or null when it is already on the list. */
  async addCity(data: { id: string; countryCode: string; name: string }): Promise<CityRow | null> {
    try {
      return await this.prisma.swipeNowCity.create({ data });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async importCities(data: { id: string; countryCode: string; name: string }[]): Promise<number> {
    const { count } = await this.prisma.swipeNowCity.createMany({ data, skipDuplicates: true });
    return count;
  }
}
