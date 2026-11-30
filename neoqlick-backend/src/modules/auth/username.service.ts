import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ActivityService } from '../activity/activity.service.js';
import { AccountProfileRepository } from './account-profile.repository.js';
import { NICKNAME_HOLD_MS, RESERVED_USERNAMES, USERNAME_PATTERN } from './auth.schemas.js';
import { toAuthUser } from './auth-user.js';

export type UsernameProblem = 'invalid' | 'reserved' | 'taken';

/** Lower-cased, without a leading @ (how usernames are typed, checked and stored). */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase().replace(/^@/, '');
}

/** Whether Prisma refused a write because the value is taken (P2002). */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * The account's unique username (architecture 5.5): the name the account shows in the three
 * apps. Setting it writes the account and the apps' nicknames in one transaction.
 */
@Injectable()
export class UsernameService {
  constructor(
    private readonly repository: AccountProfileRepository,
    private readonly activity: ActivityService,
  ) {}

  /**
   * Why `userId` (null: someone signing up) can't use a username, or null. The one rule for
   * every place that sets it.
   */
  async problem(
    userId: string | null,
    username: string,
    now = new Date(),
  ): Promise<UsernameProblem | null> {
    if (!USERNAME_PATTERN.test(username)) return 'invalid';
    if (RESERVED_USERNAMES.has(username.replace(/[._]/g, ''))) {
      // Reserved names keep people from posing as the team; the team's own accounts may use them.
      const caller = userId ? await this.repository.findUser(userId) : null;
      if (caller?.role !== 'ADMIN') return 'reserved';
    }
    const since = new Date(now.getTime() - NICKNAME_HOLD_MS);
    return (await this.repository.taken(username, userId, since)) ? 'taken' : null;
  }

  /**
   * Chooses or changes the username: 400 invalid or reserved, 409 taken (also when two people
   * claim it together: the unique index settles it). It can't be removed once set.
   */
  async claim(
    userId: string,
    raw: string | null,
    field = 'username',
    now = new Date(),
  ): Promise<AuthUser> {
    const user = await this.repository.findUser(userId);
    if (!user || !user.isActive) throw new UnauthorizedException('Account not available');
    if (raw === null) {
      if (user.username) {
        throw new BadRequestException({
          errors: [{ path: field, message: 'A username cannot be removed' }],
        });
      }
      return toAuthUser(user);
    }
    const username = normalizeUsername(raw);
    if (username === user.username) return toAuthUser(user);
    const problem = await this.problem(userId, username, now);
    if (problem === 'taken') throw new ConflictException('This username is taken');
    if (problem) {
      throw new BadRequestException({ errors: [{ path: field, message: `Username ${problem}` }] });
    }
    let updated;
    try {
      updated = await this.repository.setUsername(userId, username, now);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This username is taken');
      throw error;
    }
    await this.activity.record(toAuthUser(updated), {
      action: 'account.username_changed',
      targetId: user.id,
      targetLabel: `@${username}`,
      details: { from: user.username, to: username },
    });
    return toAuthUser(updated);
  }
}
