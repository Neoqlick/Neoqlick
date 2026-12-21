import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ActivityService } from '../activity/activity.service.js';
import { withoutMentions } from './swipe-flash-stickers.rules.js';
import { SwipeHeldCasesRepository } from './swipe-held-cases.repository.js';
import type { DecideHeldCaseInput, PreserveHeldCaseInput } from './swipe-social-ops.schemas.js';
import { FlashStorage } from './swipe.storage.js';

/** Admin service for detached held cases. */
@Injectable()
export class SwipeHeldCasesService {
  private readonly logger = new Logger(SwipeHeldCasesService.name);

  constructor(
    private readonly repository: SwipeHeldCasesRepository,
    private readonly storage: FlashStorage,
    private readonly activity: ActivityService,
  ) {}

  private async removeFile(key: string | null): Promise<void> {
    if (!key) return;
    await this.storage.remove(key).catch((error: unknown) => {
      this.logger.error(`Could not remove held-case file ${key}: ${String(error)}`);
    });
  }

  async list() {
    const rows = await this.repository.list();
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        flashRef: row.flashRef,
        hasFile: row.storageKey !== null,
        category: row.category,
        reports: row.reports,
        authorNickname: row.authorNickname,
        // What the Flash's stickers said: texts and emoji, never a mention (a held case keeps none).
        stickers: withoutMentions(row.stickers),
        openedAt: row.openedAt.toISOString(),
        decidedAt: row.decidedAt?.toISOString() ?? null,
        decision: row.decision,
        fileKeepUntil: row.fileKeepUntil?.toISOString() ?? null,
        preserve: row.preserve,
        preserveNote: row.preserveNote,
      })),
    };
  }

  /** Fail-closed file opening: logs `swipe.held_case_opened` FIRST via `recordRequired` (503 on failure). */
  async openFile(actor: AuthUser, id: string): Promise<Buffer> {
    const item = await this.repository.findById(id);
    if (!item || !item.storageKey) throw new NotFoundException('Held case file not found');
    await this.activity.recordRequired(actor, {
      action: 'swipe.held_case_opened',
      targetId: item.id,
      targetLabel: item.flashRef ?? item.id.slice(0, 8),
      details: { kind: item.kind, category: item.category },
    });
    const bytes = await this.storage.readAll(item.storageKey);
    if (!bytes) throw new NotFoundException('Held case file not found');
    return bytes;
  }

  async decide(
    actor: AuthUser,
    id: string,
    input: DecideHeldCaseInput,
    now = new Date(),
  ): Promise<void> {
    const result = await this.repository.decide(id, input.decision, input.blockImage, now);
    if (!result) throw new NotFoundException('No open held case');
    await this.removeFile(result.removeKey);
    await this.activity.record(actor, {
      action: 'swipe.held_case_decided',
      targetId: result.item.id,
      targetLabel: result.item.flashRef ?? result.item.id.slice(0, 8),
      details: { decision: input.decision, blockedHash: result.blockedHash !== null },
    });
  }

  async preserve(
    actor: AuthUser,
    id: string,
    input: PreserveHeldCaseInput,
    now = new Date(),
  ): Promise<void> {
    const result = await this.repository.preserve(id, input.on, input.note || null, now);
    if (!result) throw new NotFoundException('Held case not found');
    await this.removeFile(result.removeKey);
    await this.activity.record(actor, {
      action: 'swipe.held_case_preserved',
      targetId: result.item.id,
      targetLabel: result.item.flashRef ?? result.item.id.slice(0, 8),
      details: { on: input.on, note: input.on ? (input.note ?? null) : null },
    });
  }

  async cleanupExpired(now = new Date()): Promise<number> {
    const res = await this.repository.cleanupExpired(now);
    for (const key of res.removeKeys) await this.removeFile(key);
    return res.deleted;
  }
}
