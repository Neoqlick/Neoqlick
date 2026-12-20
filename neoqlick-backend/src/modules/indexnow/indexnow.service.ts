import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { CruisingService } from '../cruising/cruising.service.js';
import { IndexNowClient } from './indexnow.client.js';
import { IndexNowRepository } from './indexnow.repository.js';
import { INDEXNOW_PAGE_LOCALES } from './indexnow.tokens.js';
import {
  LEGACY_PAGE_LOCALES,
  SCAN_EVERY_MS,
  addedLocales,
  changesBetween,
  chunk,
  listedPages,
  outcomeOf,
  pathsPerRequest,
  retryDelayMs,
  sameLocales,
  urlsOf,
} from './indexnow.rules.js';

/** How often the timer looks at the clock; a read and a retry happen when they are due. */
const TICK_MS = 60 * 1000;

export type IndexNowResult = 'off' | 'busy' | 'idle' | 'sent' | 'waiting' | 'failed';

/**
 * Tells IndexNow about public Cruising pages that are new, changed or gone. Never part of a
 * request: a timer reads the sitemap, remembers what changed and sends it in batches. Without
 * `INDEXNOW_KEY` there is nothing to send and it does nothing.
 */
@Injectable()
export class IndexNowService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(IndexNowService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private nextScanAt = 0;
  private retryAt = 0;
  private failures = 0;
  private refusalLogged = false;

  constructor(
    private readonly repository: IndexNowRepository,
    private readonly cruising: CruisingService,
    private readonly client: IndexNowClient,
    private readonly config: AppConfigService,
    /** The languages every page is sent in (the list can change between two turns in a test). */
    @Inject(INDEXNOW_PAGE_LOCALES) private readonly localeList: readonly string[],
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.config.indexNowKey) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /**
   * One turn of the timer: reads the sitemap when the 10 minutes are up, then sends what is due
   * unless a failure's wait is still running. One at a time. Never throws.
   */
  async tick(now = new Date()): Promise<IndexNowResult> {
    const key = this.config.indexNowKey;
    if (!key) return 'off';
    if (this.running) return 'busy';
    this.running = true;
    try {
      if (now.getTime() >= this.nextScanAt) {
        await this.scan(now);
        this.nextScanAt = now.getTime() + SCAN_EVERY_MS;
      }
      return await this.flush(key, now);
    } catch (error) {
      this.logger.error(`IndexNow turn failed: ${String(error)}`);
      return 'failed';
    } finally {
      this.running = false;
    }
  }

  /** Remembers what the sitemap lists now against what was known, and queues the differences. */
  private async scan(now: Date): Promise<void> {
    const { items } = await this.cruising.sitemap();
    const changes = changesBetween(listedPages(items), await this.repository.all());
    await this.repository.queue(changes, now);
    await this.syncLocales();
  }

  /**
   * When the languages differ from the ones last sent, every listed page owes the added ones (and
   * nothing is owed for a removed one), then the new set is stored. Stored last and together with
   * the owed languages, so a failure is repeated and a success is never repeated.
   */
  private async syncLocales(): Promise<void> {
    const current = this.localeList;
    const stored = (await this.repository.sentLocales()) ?? LEGACY_PAGE_LOCALES;
    if (sameLocales(stored, current)) return;
    await this.repository.applyLocales(current, addedLocales(stored, current));
  }

  /** Sends the queued addresses in requests of at most 10,000 URLs. */
  private async flush(key: string, now: Date): Promise<IndexNowResult> {
    const pending = await this.repository.pending();
    if (pending.length === 0) return 'idle';
    if (now.getTime() < this.retryAt) return 'waiting';
    const origin = this.config.webappUrl('cruising');
    const body = { host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt` };
    let result: IndexNowResult = 'sent';
    const locales = this.localeList;
    for (const part of chunk(pending, pathsPerRequest(locales))) {
      const sends = part.map((page) => ({
        path: page.path,
        queuedAt: page.queuedAt,
        locales: page.full ? locales : locales.filter((l) => page.owed.includes(l)),
      }));
      const urlList = sends.flatMap((send) => urlsOf(origin, send.path, send.locales));
      let status: number | undefined;
      try {
        status = await this.client.submit(this.config.indexNowEndpoint, { ...body, urlList });
      } catch {
        // Only that there was no answer is logged below: never the address or the key.
      }
      const outcome = status === undefined ? 'retry' : outcomeOf(status);
      if (outcome === 'sent') {
        await this.repository.sent(sends);
        this.failures = 0;
        this.refusalLogged = false;
        this.retryAt = 0;
        this.logger.log(`IndexNow: sent ${urlList.length} URLs (${status})`);
        continue;
      }
      // Both a bad answer and a refusal wait longer each time, up to an hour. The error is logged
      // once per run of failures (the first refusal); every other attempt is a warning that says which.
      this.failures += 1;
      this.retryAt = now.getTime() + retryDelayMs(this.failures);
      const what = status === undefined ? 'no answer' : `answer ${status}`;
      const message = `IndexNow: ${what} for ${urlList.length} URLs, attempt ${this.failures}, trying again later`;
      if (outcome === 'refused' && !this.refusalLogged) {
        this.refusalLogged = true;
        // A refusal (a wrong key file, an address of another host) is not fixed by waiting alone.
        this.logger.error(message);
      } else {
        this.logger.warn(message);
      }
      result = 'failed';
      break;
    }
    return result;
  }
}
