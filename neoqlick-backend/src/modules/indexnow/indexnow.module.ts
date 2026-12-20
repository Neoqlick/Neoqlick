import { Module } from '@nestjs/common';
import { CruisingModule } from '../cruising/cruising.module.js';
import { FetchIndexNowClient, IndexNowClient } from './indexnow.client.js';
import { IndexNowRepository } from './indexnow.repository.js';
import { IndexNowService } from './indexnow.service.js';

/** The IndexNow job: no routes, a timer that tells search engines about public Cruising pages. */
@Module({
  imports: [CruisingModule],
  providers: [
    IndexNowRepository,
    IndexNowService,
    { provide: IndexNowClient, useClass: FetchIndexNowClient },
  ],
})
export class IndexNowModule {}
