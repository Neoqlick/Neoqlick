import { Module } from '@nestjs/common';
import { CruisingModule } from '../cruising/cruising.module.js';
import { FetchIndexNowClient, IndexNowClient } from './indexnow.client.js';
import { IndexNowRepository } from './indexnow.repository.js';
import { CRUISING_PAGE_LOCALES } from './indexnow.rules.js';
import { IndexNowService } from './indexnow.service.js';
import { INDEXNOW_PAGE_LOCALES } from './indexnow.tokens.js';

/** The IndexNow job: no routes, a timer that tells search engines about public Cruising pages. */
@Module({
  imports: [CruisingModule],
  providers: [
    IndexNowRepository,
    IndexNowService,
    { provide: IndexNowClient, useClass: FetchIndexNowClient },
    { provide: INDEXNOW_PAGE_LOCALES, useValue: CRUISING_PAGE_LOCALES },
  ],
})
export class IndexNowModule {}
