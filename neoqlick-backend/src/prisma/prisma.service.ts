import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../config/app-config.service.js';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Waiting for a free connection (or for the database to answer a new one) fails after this long
 * instead of hanging a request for ever. There is no limit on a query: the cleanup jobs and the
 * bulk deletes and the 15 s transactions have no duration known from the code, so no safe value.
 */
const CONNECTION_TIMEOUT_MS = 10_000;

/** The single Prisma client of the app (PostgreSQL through the `pg` driver adapter). */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: AppConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: config.databaseUrl,
        connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
