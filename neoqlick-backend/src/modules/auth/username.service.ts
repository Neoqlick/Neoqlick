import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { isUniqueViolation } from '../../common/unique-violation.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { User } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AccountProfileRepository } from './account-profile.repository.js';
import { NICKNAME_HOLD_MS, RESERVED_USERNAMES, USERNAME_PATTERN } from './auth.schemas.js';
import { toAuthUser } from './auth-user.js';

export type UsernameProblem = 'invalid' | 'reserved' | 'taken';

/** Lower-cased, without a leading @ (how usernames are typed, checked and stored). */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase().replace(/^@/, '');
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
   * The normalised username `raw` for `userId`, or the refusal: 400 invalid or reserved, 409
   * `USERNAME_TAKEN` (with the field), both on `field`.
   */
  async validate(
    userId: string,
    raw: string,
    field = 'username',
    now = new Date(),
  ): Promise<string> {
    const username = normalizeUsername(raw);
    const problem = await this.problem(userId, username, now);
    if (problem === 'taken') throw usernameTakenError(field);
    if (problem) {
      throw new BadRequestException({ errors: [{ path: field, message: `Username ${problem}` }] });
    }
    return username;
  }

  /**
   * Chooses or changes the username (sending the current one again syncs the apps' names, so a
   * member from before the shared profile can unify them). 409 `USERNAME_TAKEN` also when two
   * people claim it together: the unique index settles it. It can't be removed once set.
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
    let username = normalizeUsername(raw);
    if (username === user.username) {
      // An old name the apps can't take (a dot, a reserved word) stays as it is.
      const problem = await this.problem(userId, username, now);
      if (problem === 'invalid' || problem === 'reserved') return toAuthUser(user);
    }
    username = await this.validate(userId, username, field, now);
    let updated;
    try {
      updated = await this.repository.setUsername(userId, username, now);
    } catch (error) {
      if (isUniqueViolation(error)) throw usernameTakenError(field);
      throw error;
    }
    if (username !== user.username) await this.logChange(updated, user.username);
    return toAuthUser(updated);
  }

  async logChange(user: User, from: string | null): Promise<void> {
    await this.activity.record(toAuthUser(user), {
      action: 'account.username_changed',
      targetId: user.id,
      targetLabel: `@${user.username}`,
      details: { from, to: user.username },
    });
  }
}

/** 409 for a name someone else has: a stable `code` and the field it is about. */
export function usernameTakenError(field: string): ConflictException {
  return new ConflictException({
    detail: 'This username is taken',
    code: 'USERNAME_TAKEN',
    errors: [{ path: field, message: 'Username taken' }],
  });
}
