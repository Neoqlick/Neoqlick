import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  PROFILE_OPENABLE,
  type ProfileOpenable,
  type ProfileOpenableRegistry,
} from '../adult/profile-openable.js';
import { personShown } from './swipe-people.rules.js';
import { SwipeRepository } from './swipe.repository.js';

/**
 * Swipe's `profileOpenableBy` for the linked profiles: the person's page by the same facts and
 * the same function (`personShown`) the page uses. It reads only: no miss is counted and nothing
 * is recorded about the viewer or the page.
 */
@Injectable()
export class SwipeProfileOpenable implements ProfileOpenable, OnModuleInit {
  readonly app = 'SWIPE' as const;

  constructor(
    private readonly repository: SwipeRepository,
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
    const facts = await this.repository.personFacts(viewerId, { id: targetUserId }, now);
    return personShown(facts, viewerId, now) !== null;
  }
}
