import { Injectable } from '@nestjs/common';
import {
  inboxCounts,
  inboxRows,
  type InboxCounts,
  type InboxRowFacts,
  type InboxTables,
} from '../../common/inbox-queries.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { InboxCursor } from '../inbox/inbox.rules.js';

const TABLES: InboxTables = {
  app: 'CRUISING',
  conversations: 'cruising_conversations',
  messages: 'cruising_messages',
  messageConversation: 'conversation_id',
  blocks: 'cruising_blocks',
  profiles: 'cruising_profiles',
};

/** What the inbox reads of Cruising's conversations: queries only, nothing is written. */
@Injectable()
export class CruisingInboxRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The person's standing columns in Cruising, or null when they have not entered. */
  standing(userId: string) {
    return this.prisma.cruisingProfile.findUnique({
      where: { userId },
      select: { termsVersion: true, suspendedAt: true, suspendedUntil: true },
    });
  }

  rows(
    userId: string,
    options: { unreadOnly: boolean; after: InboxCursor | null; limit: number },
  ): Promise<InboxRowFacts[]> {
    return inboxRows(this.prisma, TABLES, userId, options);
  }

  counts(userId: string, ids: string[]): Promise<Map<string, InboxCounts>> {
    return inboxCounts(this.prisma, TABLES, userId, ids);
  }
}
