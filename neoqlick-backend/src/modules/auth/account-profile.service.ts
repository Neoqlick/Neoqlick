import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { MAX_AGE, MIN_AGE, birthYearOf } from '../../common/age.js';
import { isUniqueViolation } from '../../common/unique-violation.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { AccountGender, User } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { AccountProfileRepository } from './account-profile.repository.js';
import { USERNAME_PATTERN, type CompletionInput, type UpdateProfileInput } from './auth.schemas.js';
import { usernameTakenError, UsernameService } from './username.service.js';

/** What an account still has to give before it can enter an app. */
export type MissingField = 'birthDate' | 'username';

/** The shared profile (architecture 5.5); the date of birth is never in it, only the year. */
export interface SharedProfile {
  username: string | null;
  birthYear: number | null;
  adultConfirmedAt: string | null;
  gender: AccountGender | null;
  country: string | null;
  missing: MissingField[];
}

/** What an app copies into a new profile at entry. */
export interface EntryData {
  username: string;
  birthYear: number;
  gender: AccountGender | null;
  country: string | null;
}

export function missingOf(
  user: Pick<User, 'username' | 'birthYear' | 'adultConfirmedAt'>,
): MissingField[] {
  const missing: MissingField[] = [];
  if (!user.birthYear || !user.adultConfirmedAt) missing.push('birthDate');
  if (!user.username || !USERNAME_PATTERN.test(user.username)) missing.push('username');
  return missing;
}

/**
 * The account's username, age, gender and country, which the three apps read and never ask for
 * again (architecture 5.5, decision 33).
 */
@Injectable()
export class AccountProfileService {
  constructor(
    private readonly repository: AccountProfileRepository,
    private readonly usernames: UsernameService,
    private readonly activity: ActivityService,
    private readonly verification: AdultVerificationService,
  ) {}

  async profile(userId: string): Promise<SharedProfile> {
    return this.viewOf(await this.activeUser(userId));
  }

  /**
   * Gender, country and a corrected date of birth. The date is checked first (403 under 18 and
   * nothing at all changes, 400 over 120); only its year is kept and logged.
   */
  async update(
    actor: AuthUser,
    input: UpdateProfileInput,
    now = new Date(),
  ): Promise<SharedProfile> {
    const user = await this.activeUser(actor.id);
    const birthYear = input.birthDate ? birthYearOf(input.birthDate, now) : undefined;
    const updated = await this.repository.updateShared(
      user.id,
      { gender: input.gender, country: input.country, birthYear },
      now,
    );
    if (birthYear !== undefined && birthYear !== user.birthYear) {
      await this.logBirthYear(actor, user, user.birthYear, birthYear);
    }
    return this.viewOf(updated);
  }

  /**
   * The completion page: only what the account is missing, never a value already set (409
   * `ALREADY_SET`). The username and the year are saved together or not at all.
   */
  async complete(
    actor: AuthUser,
    input: CompletionInput,
    now = new Date(),
  ): Promise<SharedProfile> {
    const user = await this.activeUser(actor.id);
    const missing = missingOf(user);
    for (const [field, key] of [
      ['birthDate', input.birthDate],
      ['username', input.username],
    ] as const) {
      if (key !== undefined && !missing.includes(field)) {
        throw new ConflictException({
          detail: `The ${field === 'birthDate' ? 'date of birth' : 'username'} is already set`,
          code: 'ALREADY_SET',
          errors: [{ path: field, message: 'Already set' }],
        });
      }
    }
    // Everything that can be refused comes before anything is written; under 18 first.
    const birthYear = input.birthDate ? birthYearOf(input.birthDate, now) : undefined;
    const username =
      input.username === undefined
        ? undefined
        : await this.usernames.validate(user.id, input.username, 'username', now);
    let saved: User;
    try {
      saved = await this.repository.complete(user.id, { username, birthYear }, now);
    } catch (error) {
      if (isUniqueViolation(error)) throw usernameTakenError('username');
      throw error;
    }
    if (username !== undefined) {
      await this.usernames.logChange(saved, user.username);
      await this.verification.nameChanged(user.id, now);
    }
    if (birthYear !== undefined) await this.logBirthYear(actor, user, user.birthYear, birthYear);
    return this.viewOf(saved);
  }

  /**
   * Gender and country saved in any app: the account and the app profiles that exist. Omitted
   * means unchanged, null clears.
   */
  async saveShared(
    userId: string,
    changes: { gender?: AccountGender | null; country?: string | null },
    now = new Date(),
  ): Promise<void> {
    if (changes.gender === undefined && changes.country === undefined) return;
    await this.repository.updateShared(userId, changes, now);
  }

  /**
   * What an app's entry copies into the new profile; 409 `ACCOUNT_INCOMPLETE` when the account
   * lacks its age or a username valid in every app. Only at entry: members already in are never
   * locked out.
   */
  async forEntry(userId: string): Promise<EntryData> {
    const user = await this.activeUser(userId);
    if (missingOf(user).length > 0 || !user.birthYear || !user.username) {
      throw new ConflictException({
        message: 'Complete your account first: your date of birth and a username',
        code: 'ACCOUNT_INCOMPLETE',
      });
    }
    if (new Date().getUTCFullYear() - user.birthYear < MIN_AGE) {
      throw new ForbiddenException('Neoqlick is only for people aged 18 or over');
    }
    return {
      username: user.username,
      birthYear: user.birthYear,
      gender: user.gender,
      country: user.country,
    };
  }

  /**
   * Checks the team's correction of an age before anything is written: 409 when the person never
   * declared one (an admin can't stand in for that), 403 for under 18 and 400 for over 120, both
   * by year only, so the year someone turns 18 is refused: they may still be 17.
   */
  async assertAdminBirthYear(userId: string, birthYear: number, now = new Date()): Promise<User> {
    const user = await this.repository.findUser(userId);
    if (!user) throw new NotFoundException('User not found');
    if (!user.birthYear) {
      throw new ConflictException(
        'This person has not given a date of birth: it is theirs to give',
      );
    }
    const year = now.getUTCFullYear();
    if (birthYear >= year - MIN_AGE) {
      throw new ForbiddenException('Neoqlick is only for people aged 18 or over');
    }
    if (birthYear < year - MAX_AGE) {
      throw new BadRequestException({
        errors: [{ path: 'birthYear', message: 'Check the year of birth' }],
      });
    }
    return user;
  }

  /** The team corrects an age: mirrored to the app profiles, `adultConfirmedAt` left as it is. */
  async setBirthYearAsAdmin(
    actor: AuthUser,
    userId: string,
    birthYear: number,
    now = new Date(),
  ): Promise<void> {
    const user = await this.assertAdminBirthYear(userId, birthYear, now);
    if (user.birthYear === birthYear) return;
    await this.repository.updateShared(userId, { birthYear, stampAge: false }, now);
    await this.activity.record(actor, {
      action: 'user.birth_year_changed',
      targetId: userId,
      targetLabel: user.email,
      details: { from: user.birthYear, to: birthYear },
    });
  }

  private logBirthYear(actor: AuthUser, user: User, from: number | null, to: number) {
    return this.activity.record(actor, {
      action: 'account.birth_year_changed',
      targetId: user.id,
      targetLabel: user.email,
      details: { from, to },
    });
  }

  private viewOf(user: User): SharedProfile {
    return {
      username: user.username,
      birthYear: user.birthYear,
      adultConfirmedAt: user.adultConfirmedAt?.toISOString() ?? null,
      gender: user.gender,
      country: user.country,
      missing: missingOf(user),
    };
  }

  private async activeUser(userId: string): Promise<User> {
    const user = await this.repository.findUser(userId);
    if (!user || !user.isActive) throw new UnauthorizedException('Account not available');
    return user;
  }
}
