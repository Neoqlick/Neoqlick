import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { MailService } from '../mail/mail.service.js';
import { swipeWatchdogEmail } from './swipe-emails.js';
import { SwipeSocialMetricsRepository } from './swipe-social-metrics.repository.js';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Anonymous social metrics, admin health overview, retention cleanup and watchdog emails
 * (architecture 6.2.1.6, 6.2.1.8, 6.2.1.12).
 */
@Injectable()
export class SwipeSocialMetricsService {
  private readonly logger = new Logger(SwipeSocialMetricsService.name);
  private lastOverdueMailAt = 0;
  private lastSeriousMailAt = 0;

  constructor(
    private readonly repository: SwipeSocialMetricsRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  /** Increments an anonymous daily counter; never throws so it never breaks user flows. */
  async record(key: string, now = new Date()): Promise<void> {
    try {
      await this.repository.increment(key, now);
    } catch (error) {
      this.logger.warn(`Could not increment social metric ${key}: ${String(error)}`);
    }
  }

  async stats(days = 30, now = new Date()) {
    return { items: await this.repository.stats(days, now) };
  }

  health(now = new Date()) {
    return this.repository.health(now);
  }

  cleanupRetention(now = new Date()) {
    return this.repository.cleanupRetention(now);
  }

  /**
   * Watchdog (called from `flashCatchUp`, architecture 6.2.1.8):
   * Emails `TEAM_NOTIFY_TO` at most every 6 hours while hidden Flashes are past target or files
   * are > 1 h overdue, and at most daily while unresolved serious cases exist.
   */
  async runWatchdog(now = new Date()): Promise<boolean> {
    if (!this.config.teamNotifyTo) return false;
    const health = await this.repository.health(now);
    const lines: string[] = [];

    const dueOverdue =
      (health.overdueHiddenFlashes > 0 || health.overdueFiles > 0) &&
      now.getTime() - this.lastOverdueMailAt >= SIX_HOURS_MS;
    if (dueOverdue) {
      if (health.overdueHiddenFlashes > 0) {
        lines.push(`Hidden Flashes past decision target: ${health.overdueHiddenFlashes}.`);
      }
      if (health.overdueFiles > 0) {
        lines.push(`Overdue Flash files on disk (> 1 h): ${health.overdueFiles}.`);
      }
      this.lastOverdueMailAt = now.getTime();
    }

    const dueSerious =
      (health.openSeriousReports > 0 || health.openHeldCases > 0) &&
      now.getTime() - this.lastSeriousMailAt >= DAY_MS;
    if (dueSerious) {
      lines.push(
        `Unresolved serious social cases: ${health.openSeriousReports} open reports, ${health.openHeldCases} held cases.`,
      );
      this.lastSeriousMailAt = now.getTime();
    }

    if (lines.length === 0) return false;
    this.mail
      .send(swipeWatchdogEmail(this.config.teamNotifyTo, lines, this.config.siteUrl))
      .catch((error: unknown) => {
        this.logger.error(`Swipe watchdog email not sent: ${String(error)}`);
      });
    return true;
  }
}
