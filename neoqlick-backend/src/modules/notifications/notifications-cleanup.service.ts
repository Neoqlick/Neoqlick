import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { NotificationsRepository } from './notifications.repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Expired entries go in batches of this size. */
export const CLEANUP_BATCH = 1000;

/** The hourly cleanup of the centre: entries past their 30 days (and, until the contract step
 * drops it, the same age in Cruising's old table). Idempotent, never throws. */
@Injectable()
export class NotificationsCleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationsCleanupService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly repository: NotificationsRepository,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.cleanup(), HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Deletes the expired entries in batches; how many went. */
  async cleanup(now = new Date()): Promise<number> {
    let total = 0;
    try {
      for (;;) {
        const deleted = await this.repository.deleteExpired(now, CLEANUP_BATCH);
        total += deleted;
        if (deleted < CLEANUP_BATCH) break;
      }
      const before = new Date(now.getTime() - 30 * DAY_MS);
      for (;;) {
        const deleted = await this.repository.deleteOldCruising(before, CLEANUP_BATCH);
        total += deleted;
        if (deleted < CLEANUP_BATCH) break;
      }
    } catch (error) {
      this.logger.error(`Notification cleanup failed: ${String(error)}`);
    }
    return total;
  }
}
