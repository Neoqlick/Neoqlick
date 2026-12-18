import { Module } from '@nestjs/common';
import { CallsRepository } from './calls.repository.js';

/**
 * The 1:1 video calls of Swipe and Cruising. This step holds only the data (the log's repository)
 * and the pure rules in `calls.rules.ts`: no route, no service and no caller yet.
 */
@Module({
  providers: [CallsRepository],
  exports: [CallsRepository],
})
export class CallsModule {}
