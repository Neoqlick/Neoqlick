import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { LinkApp } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from './adult-app-store.js';
import { withDeadlockRetry } from './pair-lock.js';

/** The "Also on" switches: one row per app while the switch is on. */
@Injectable()
export class AdultLinkRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Runs `work` in one transaction. */
  transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    return withDeadlockRetry(() => this.prisma.$transaction(work, { timeout: 15_000 }));
  }

  /** The person's switches that are on. */
  settingsOf(userId: string) {
    return this.prisma.adultLinkSetting.findMany({
      where: { userId },
      select: { app: true, enabledAt: true, textVersion: true },
      orderBy: { app: 'asc' },
    });
  }

  /** Turns the switch on (or records the latest consent) inside the transaction. */
  async enable(db: Db, userId: string, app: LinkApp, textVersion: string, now: Date) {
    // One native statement: two turn-ons at once both succeed (a Prisma upsert may raise P2002).
    await db.$executeRaw`
      INSERT INTO adult_link_settings (id, user_id, app, enabled_at, text_version)
      VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${app}::"LinkApp", ${now}, ${textVersion})
      ON CONFLICT (user_id, app)
      DO UPDATE SET enabled_at = EXCLUDED.enabled_at, text_version = EXCLUDED.text_version`;
  }

  /** Turns the switch off: the row goes (idempotent). */
  async disable(userId: string, app: LinkApp): Promise<void> {
    await this.prisma.adultLinkSetting.deleteMany({ where: { userId, app } });
  }
}
