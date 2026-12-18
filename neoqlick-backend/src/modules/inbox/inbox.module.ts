import { Module } from '@nestjs/common';
import { CruisingModule } from '../cruising/cruising.module.js';
import { SwipeModule } from '../swipe/swipe.module.js';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';

/**
 * One list of conversations across Swipe and Cruising. It imports the two app modules and nothing
 * imports it, so it adds no cycle; each app exposes only a read-only query.
 */
@Module({
  imports: [SwipeModule, CruisingModule],
  controllers: [InboxController],
  providers: [InboxService],
})
export class InboxModule {}
