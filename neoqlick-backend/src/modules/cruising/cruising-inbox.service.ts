import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type {
  InboxEntry,
  InboxRead,
  InboxReadOptions,
  InboxSource,
  InboxState,
} from '../inbox/inbox.rules.js';
import { CruisingInboxRepository } from './cruising-inbox.repository.js';
import { isSuspended } from './cruising.rules.js';

/** Cruising's side of the inbox: its conversations, by the same rules as its own list. */
@Injectable()
export class CruisingInboxService implements InboxSource {
  readonly app = 'CRUISING' as const;

  constructor(
    private readonly repository: CruisingInboxRepository,
    private readonly config: AppConfigService,
  ) {}

  async read(userId: string, options: InboxReadOptions): Promise<InboxRead> {
    const profile = await this.repository.standing(userId);
    let state: InboxState = 'OK';
    if (!profile) state = 'NOT_ENTERED';
    else if (profile.termsVersion !== this.config.cruisingTermsVersion) state = 'TERMS';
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
          app: 'CRUISING',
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
