import { Injectable } from '@nestjs/common';
import {
  inboxCountsQuery,
  inboxRowsQuery,
  type InboxCountRecord,
  type InboxCursor,
  type InboxRowRecord,
  type InboxTables,
} from '../../common/inbox-queries.js';
import { PrismaService } from '../../prisma/prisma.service.js';

const TABLES = {
  app: 'CRUISING',
  conversations: 'cruising_conversations',
  messages: 'cruising_messages',
  messageConversation: 'conversation_id',
  blocks: 'cruising_blocks',
  profiles: 'cruising_profiles',
} as const satisfies InboxTables;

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
  ): Promise<InboxRowRecord[]> {
    return this.prisma.$queryRaw<InboxRowRecord[]>(inboxRowsQuery(TABLES, userId, options));
  }

  /** The unread count (capped) and who wrote last, for the page's conversations. */
  async counts(
    userId: string,
    ids: string[],
  ): Promise<Map<string, { unread: number; mine: boolean }>> {
    const counts = new Map<string, { unread: number; mine: boolean }>();
    if (ids.length === 0) return counts;
    const rows = await this.prisma.$queryRaw<InboxCountRecord[]>(
      inboxCountsQuery(TABLES, userId, ids),
    );
    for (const row of rows) {
      counts.set(row.id, { unread: row.unread, mine: row.last_sender === userId });
    }
    return counts;
  }
}
