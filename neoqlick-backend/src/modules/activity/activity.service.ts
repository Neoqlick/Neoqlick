import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { pageToSkipTake, paginate, type Paginated } from '../../common/types/paginated.js';
import type { ActivityLog, Prisma } from '../../generated/prisma/client.js';
import { ActivityRepository } from './activity.repository.js';
import type { ActivityAction, ListActivityQuery } from './activity.schemas.js';

export interface ActivityEntry {
  id: string;
  action: string;
  /** `id` is null once the user has been deleted; `name` is the name they had at the time. */
  actor: { id: string | null; name: string };
  target: { type: string; id: string | null; label: string | null };
  details: Record<string, unknown> | null;
  createdAt: string;
}

/** Who did it: a signed-in user, or a system actor (`id: null`) such as a deploy pipeline. */
export type ActivityActor = AuthUser | { id: null; name: string; email?: undefined };

export interface ActivityRecord {
  action: ActivityAction;
  targetId?: string | null;
  /** Human-readable name of the target at the time (title, name, email, file name). */
  targetLabel?: string | null;
  details?: Record<string, unknown>;
}

function toEntry(row: ActivityLog): ActivityEntry {
  return {
    id: row.id,
    action: row.action,
    actor: { id: row.actorId, name: row.actorName },
    target: { type: row.targetType, id: row.targetId, label: row.targetLabel },
    details: (row.details as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The activity log: who changed what, written by the services that make the changes. */
@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);

  constructor(private readonly repository: ActivityRepository) {}

  /**
   * Records a change that has already happened. Never throws: losing a log line must not turn a
   * successful change into an error for the user.
   */
  async record(actor: ActivityActor, entry: ActivityRecord): Promise<void> {
    try {
      await this.write(actor, entry);
    } catch (error) {
      this.logger.error(
        `Could not record ${entry.action}`,
        error instanceof Error ? error.stack : error,
      );
    }
  }

  /**
   * Records an audit entry that must succeed before sensitive content is served (architecture
   * 6.2.1.8: fail closed on moderator Flash / held-case file openings).
   */
  async recordRequired(actor: ActivityActor, entry: ActivityRecord): Promise<void> {
    try {
      await this.write(actor, entry);
    } catch (error) {
      this.logger.error(
        `Could not record required ${entry.action}`,
        error instanceof Error ? error.stack : error,
      );
      throw new ServiceUnavailableException('Audit log unavailable');
    }
  }

  private write(actor: ActivityActor, entry: ActivityRecord) {
    return this.repository.create({
      actorId: actor.id,
      actorName: actor.name || actor.email || 'Neoqlick',
      action: entry.action,
      targetType: entry.action.split('.')[0] ?? entry.action,
      targetId: entry.targetId ?? null,
      targetLabel: entry.targetLabel?.slice(0, 300) ?? null,
      details: (entry.details as Prisma.InputJsonValue | undefined) ?? undefined,
    });
  }

  async list(query: ListActivityQuery): Promise<Paginated<ActivityEntry>> {
    const { skip, take } = pageToSkipTake(query.page, query.pageSize);
    const { items, total } = await this.repository.list(query.targetType, skip, take);
    return paginate(items.map(toEntry), total, query.page, query.pageSize);
  }
}
