import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PageChange, StoredPage } from './indexnow.rules.js';

/** The job's memory: `indexnow_pages`. */
@Injectable()
export class IndexNowRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Every remembered address. */
  async all(): Promise<StoredPage[]> {
    const rows = await this.prisma.indexNowPage.findMany({
      select: { path: true, modified: true, listed: true },
    });
    return rows;
  }

  /** Remembers the changes and queues each one's ping (a row queued again keeps one entry). */
  async queue(changes: readonly PageChange[], now: Date): Promise<void> {
    if (changes.length === 0) return;
    const SIZE = 5000;
    for (let at = 0; at < changes.length; at += SIZE) {
      const part = changes.slice(at, at + SIZE);
      await this.prisma.$executeRaw`
        INSERT INTO indexnow_pages (path, modified, listed, queued_at)
        SELECT p, m, l, ${now}::timestamptz
        FROM unnest(${part.map((c) => c.path)}::text[], ${part.map((c) => c.modified)}::text[],
                    ${part.map((c) => c.listed)}::boolean[]) AS t(p, m, l)
        ON CONFLICT (path) DO UPDATE
          SET modified = EXCLUDED.modified, listed = EXCLUDED.listed, queued_at = EXCLUDED.queued_at`;
    }
  }

  /** The addresses whose ping is due, with whether each is still listed. */
  pending(): Promise<{ path: string; listed: boolean }[]> {
    return this.prisma.indexNowPage.findMany({
      where: { queuedAt: { not: null } },
      select: { path: true, listed: true },
      orderBy: [{ queuedAt: 'asc' }, { path: 'asc' }],
    });
  }

  /** The ping of these addresses was accepted: a removal's row goes, the rest are no longer due. */
  async sent(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.prisma.$transaction([
      this.prisma.indexNowPage.deleteMany({ where: { path: { in: [...paths] }, listed: false } }),
      this.prisma.indexNowPage.updateMany({
        where: { path: { in: [...paths] }, listed: true },
        data: { queuedAt: null },
      }),
    ]);
  }
}
