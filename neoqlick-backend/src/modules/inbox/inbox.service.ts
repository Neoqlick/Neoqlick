import { Injectable } from '@nestjs/common';
import { CruisingInboxService } from '../cruising/cruising-inbox.service.js';
import { SwipeInboxService } from '../swipe/swipe-inbox.service.js';
import {
  encodeCursor,
  INBOX_APPS,
  mergePage,
  type InboxApp,
  type InboxItem,
  type InboxSource,
  type InboxState,
} from './inbox.rules.js';
import type { InboxQuery } from './inbox.schemas.js';

export interface InboxView {
  items: InboxItem[];
  nextCursor: string | null;
  apps: Record<InboxApp, InboxState>;
}

/**
 * The one list: each app answers its own next rows (one more than the page needs) and this merges
 * them. It reads and writes nothing else, and joins no identity: a row is one conversation of one
 * app, named as that app names the other person.
 */
@Injectable()
export class InboxService {
  private readonly sources: InboxSource[];

  constructor(swipe: SwipeInboxService, cruising: CruisingInboxService) {
    this.sources = [cruising, swipe];
  }

  async list(userId: string, query: InboxQuery, now = new Date()): Promise<InboxView> {
    const reads = await Promise.all(
      this.sources.map(async (source) => ({
        app: source.app,
        read: await source.read(userId, {
          unreadOnly: query.unread,
          after: query.cursor ?? null,
          limit: !query.app || query.app === source.app ? query.limit + 1 : 0,
          now,
        }),
      })),
    );
    const apps = Object.fromEntries(INBOX_APPS.map((app) => [app, 'NOT_ENTERED'])) as Record<
      InboxApp,
      InboxState
    >;
    for (const { app, read } of reads) apps[app] = read.state;
    const { items, next } = mergePage(
      reads.map(({ read }) => read.entries),
      query.limit,
    );
    return { items, nextCursor: next ? encodeCursor(next) : null, apps };
  }
}
