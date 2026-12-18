import { Injectable } from '@nestjs/common';
import type {
  InboxEntry,
  InboxRead,
  InboxReadOptions,
  InboxSource,
  InboxState,
} from '../inbox/inbox.rules.js';
import { isSuspended } from './swipe-allowed.js';
import { SwipeInboxRepository } from './swipe-inbox.repository.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

/** Swipe's side of the inbox: its match chats, by the same rules as its own list. */
@Injectable()
export class SwipeInboxService implements InboxSource {
  readonly app = 'SWIPE' as const;

  constructor(private readonly repository: SwipeInboxRepository) {}

  async read(userId: string, options: InboxReadOptions): Promise<InboxRead> {
    const profile = await this.repository.standing(userId);
    let state: InboxState = 'OK';
    if (!profile) state = 'NOT_ENTERED';
    else if (profile.termsVersion !== SWIPE_TERMS_VERSION) state = 'TERMS';
    else if (isSuspended(profile, options.now)) state = 'SUSPENDED';
    if (state !== 'OK' || options.limit <= 0) return { state, entries: [] };

    const rows = await this.repository.rows(userId, options);
    const counts = await this.repository.counts(
      userId,
      rows.map((row) => row.id),
    );
    const entries = rows.map((row): InboxEntry => {
      const facts = counts.get(row.id);
      return {
        activityAt: row.activity_at,
        item: {
          app: 'SWIPE',
          id: row.id,
          name: row.nickname ?? '—',
          unread: facts?.unread ?? 0,
          mine: facts?.mine ?? false,
          lastMessageAt: row.last_message_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
        },
      };
    });
    return { state, entries };
  }
}
