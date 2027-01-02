import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { SfuRevocationService } from './sfu-revocation.service.js';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Hourly, and once at boot: drops the revocations whose room ended more than ten minutes ago, for
 * every feature that writes them (Videochat's groups, calls). They never counted after their expiry;
 * this only keeps the table small. Never throws.
 */
@Injectable()
export class SfuCleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SfuCleanupService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly revocations: SfuRevocationService,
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

  /** One pass. Returns how many revocations went. */
  async run(now = new Date()): Promise<number> {
    try {
      return await this.revocations.prune(now);
    } catch (error) {
      this.logger.error(`Revocation cleanup failed: ${String(error)}`);
      return 0;
    }
  }
}
