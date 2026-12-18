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
    await db.adultLinkSetting.upsert({
      where: { userId_app: { userId, app } },
      create: { userId, app, textVersion, enabledAt: now },
      update: { textVersion, enabledAt: now },
    });
  }

  /** Turns the switch off: the row goes (idempotent). */
  async disable(userId: string, app: LinkApp): Promise<void> {
    await this.prisma.adultLinkSetting.deleteMany({ where: { userId, app } });
  }
}
