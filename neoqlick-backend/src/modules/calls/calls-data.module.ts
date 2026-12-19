import { Module } from '@nestjs/common';
import { CallsRepository } from './calls.repository.js';

/**
 * The call log's repository alone: a leaf, so the safety module (the admin read) and the calls module
 * can both use it without importing each other.
 */
@Module({
  providers: [CallsRepository],
  exports: [CallsRepository],
})
export class CallsDataModule {}
