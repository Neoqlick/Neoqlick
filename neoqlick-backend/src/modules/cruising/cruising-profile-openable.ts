import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  PROFILE_OPENABLE,
  type ProfileOpenable,
  type ProfileOpenableRegistry,
} from '../adult/profile-openable.js';
import { memberPageOpen } from './cruising.rules.js';
import { CruisingRepository } from './cruising.repository.js';

/**
 * Cruising's `profileOpenableBy` for the linked profiles: the member page's own rule
 * (`memberPageOpen`) plus the shared suspension. Read only: no visit is recorded.
 */
@Injectable()
export class CruisingProfileOpenable implements ProfileOpenable, OnModuleInit {
  readonly app = 'CRUISING' as const;

  constructor(
    private readonly repository: CruisingRepository,
    @Inject(PROFILE_OPENABLE) private readonly registry: ProfileOpenableRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async profileOpenableBy(
    viewerId: string,
    targetUserId: string,
    now = new Date(),
  ): Promise<boolean> {
    // The same reads whatever the answer.
    const target = await this.repository.findProfile(targetUserId);
    const hidden = await this.repository.hiddenIds(viewerId);
    const shared = await this.repository.hasSharedSuspension(targetUserId, now);
    return !shared && memberPageOpen(target, viewerId, hidden, now);
  }
}
