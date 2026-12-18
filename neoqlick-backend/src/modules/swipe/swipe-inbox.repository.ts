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
  app: 'SWIPE',
  conversations: 'swipe_matches',
  messages: 'swipe_messages',
  messageConversation: 'match_id',
  blocks: 'swipe_blocks',
  profiles: 'swipe_profiles',
};

/** What the inbox reads of Swipe's conversations: queries only, nothing is written. */
@Injectable()
export class SwipeInboxRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The person's standing columns in Swipe, or null when they have not entered. */
  standing(userId: string) {
    return this.prisma.swipeProfile.findUnique({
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
