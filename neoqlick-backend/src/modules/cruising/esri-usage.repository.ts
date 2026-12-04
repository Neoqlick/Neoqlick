import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Thrown inside the transaction to undo the month's count when the day's is already at its cap. */
class DayCapReached extends Error {}

export interface EsriUsage {
  /** Tiles fetched from Esri in the UTC day and in the UTC month asked for. */
  day: number;
  month: number;
}

/** What the daily and monthly caps count: the tiles fetched from Esri (kept in the database). */
@Injectable()
export class EsriUsageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The two counters (0 for a period with no row yet). */
  async usage(day: string, month: string): Promise<EsriUsage> {
    const rows = await this.prisma.esriTileUsage.findMany({
      where: { period: { in: [day, month] } },
    });
    const count = (period: string): number => rows.find((row) => row.period === period)?.tiles ?? 0;
    return { day: count(day), month: count(month) };
  }

  /**
   * Counts one tile against the month and the day, only if both are under their cap (each row is
   * raised by one `UPDATE` that checks the cap itself, so two requests never pass the same last
   * place). Month first, then day, always in this order. False when either cap is reached, and
   * nothing is counted then.
   */
  async reserve(
    period: { day: string; month: string },
    caps: { day: number; month: number },
  ): Promise<{ ok: true } | { ok: false; reached: 'day' | 'month' }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const bump = async (key: string, cap: number): Promise<boolean> => {
          const rows = await tx.$queryRaw<{ tiles: number }[]>`
            INSERT INTO esri_tile_usage (period, tiles, updated_at)
            VALUES (${key}, 1, now())
            ON CONFLICT (period) DO UPDATE
              SET tiles = esri_tile_usage.tiles + 1, updated_at = now()
              WHERE esri_tile_usage.tiles < ${cap}
            RETURNING tiles`;
          return rows.length > 0;
        };
        if (!(await bump(period.month, caps.month)))
          return { ok: false as const, reached: 'month' };
        if (!(await bump(period.day, caps.day))) throw new DayCapReached();
        return { ok: true as const };
      });
    } catch (error) {
      if (error instanceof DayCapReached) return { ok: false, reached: 'day' };
      throw error;
    }
  }

  /** Gives back a counted tile whose fetch failed (Esri returned none, so none was served). */
  async release(period: { day: string; month: string }): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE esri_tile_usage
      SET tiles = GREATEST(tiles - 1, 0), updated_at = now()
      WHERE period IN (${period.day}, ${period.month})`;
  }
}
