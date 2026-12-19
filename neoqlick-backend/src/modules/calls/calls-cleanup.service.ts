import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { CallsRepository } from './calls.repository.js';

const HOUR_MS = 60 * 60 * 1000;
const BATCH = 1000;

/** Deletes the call log past its 30 days, hourly and once at boot, in batches. Never throws. */
@Injectable()
export class AdultCallsCleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdultCallsCleanupService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly repo: CallsRepository,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    void this.run();
    this.timer = setInterval(() => void this.run(), HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** One pass: batches until one comes back short. Returns how many rows went. */
  async run(now = new Date()): Promise<number> {
    let total = 0;
    try {
      for (;;) {
        const deleted = await this.repo.deleteExpired(now, BATCH);
        total += deleted;
        if (deleted < BATCH) break;
      }
    } catch (error) {
      this.logger.error(`Call log cleanup failed: ${String(error)}`);
    }
    return total;
  }
}
