import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PageChange, StoredPage } from './indexnow.rules.js';

/** An address with a ping due. */
export interface PendingPage {
  path: string;
  listed: boolean;
  /** Queued: goes in every language. */
  full: boolean;
  /** The languages it owes when it is not `full`. */
  owed: string[];
}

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

  /**
   * The addresses with something due: `full` ones go in every language, the others only in their
   * owed languages.
   */
  async pending(): Promise<PendingPage[]> {
    const rows = await this.prisma.indexNowPage.findMany({
      where: { OR: [{ queuedAt: { not: null } }, { owedLocales: { isEmpty: false } }] },
      select: { path: true, listed: true, queuedAt: true, owedLocales: true },
      orderBy: [{ queuedAt: { sort: 'asc', nulls: 'last' } }, { path: 'asc' }],
    });
    return rows.map((row) => ({
      path: row.path,
      listed: row.listed,
      full: row.queuedAt !== null,
      owed: row.owedLocales,
    }));
  }

  /** The languages the pages were last sent in, or null before the first scan stored them. */
  async sentLocales(): Promise<string[] | null> {
    const row = await this.prisma.indexNowState.findUnique({ where: { id: 1 } });
    return row?.locales ?? null;
  }

  /**
   * One transaction: every listed address owes the `added` languages (on top of what it already
   * owed), nothing owes a language that is no longer in `current`, and `current` is remembered as
   * what was sent. A failure leaves both as they were, so the next scan does it again.
   */
  async applyLocales(current: readonly string[], added: readonly string[]): Promise<void> {
    const now = [...current];
    const more = [...added];
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        UPDATE indexnow_pages SET owed_locales = COALESCE((
          SELECT array_agg(DISTINCT x ORDER BY x)
          FROM unnest(CASE WHEN listed THEN owed_locales || ${more}::text[] ELSE owed_locales END) AS x
          WHERE x = ANY(${now}::text[])), '{}')`,
      this.prisma.indexNowState.upsert({
        where: { id: 1 },
        create: { id: 1, locales: now },
        update: { locales: now },
      }),
    ]);
  }

  /** The ping of these addresses was accepted: a removal's row goes, the rest are no longer due. */
  async sent(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.prisma.$transaction([
      this.prisma.indexNowPage.deleteMany({ where: { path: { in: [...paths] }, listed: false } }),
      this.prisma.indexNowPage.updateMany({
        where: { path: { in: [...paths] }, listed: true },
        data: { queuedAt: null, owedLocales: [] },
      }),
    ]);
  }
}
