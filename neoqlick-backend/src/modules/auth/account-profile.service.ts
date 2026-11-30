import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { MIN_AGE, birthYearOf } from '../../common/age.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { AccountGender, User } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { AccountProfileRepository } from './account-profile.repository.js';
import { USERNAME_PATTERN, type CompletionInput, type UpdateProfileInput } from './auth.schemas.js';
import { UsernameService } from './username.service.js';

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

export function missingOf(user: Pick<User, 'username' | 'birthYear'>): MissingField[] {
  const missing: MissingField[] = [];
  if (!user.birthYear) missing.push('birthDate');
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

  /** The completion page: only what the account is missing; never a value already set. */
  async complete(
    actor: AuthUser,
    input: CompletionInput,
    now = new Date(),
  ): Promise<SharedProfile> {
    const user = await this.activeUser(actor.id);
    const missing = missingOf(user);
    if (input.birthDate !== undefined && !missing.includes('birthDate')) {
      throw new ConflictException('The date of birth is already set');
    }
    if (input.username !== undefined && !missing.includes('username')) {
      throw new ConflictException('The username is already set');
    }
    // The age first: under 18 changes nothing.
    const birthYear = input.birthDate ? birthYearOf(input.birthDate, now) : undefined;
    // Then the username, the step that can be refused: the form is sent again whole, so a date
    // saved beside a taken name would come back as already set.
    if (input.username !== undefined) {
      await this.usernames.claim(user.id, input.username, 'username', now);
      await this.verification.nameChanged(user.id, now);
    }
    if (birthYear !== undefined) {
      await this.repository.updateShared(user.id, { birthYear }, now);
      await this.logBirthYear(actor, user, null, birthYear);
    }
    return this.viewOf(await this.activeUser(actor.id));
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

  /** The team corrects an age (never to under 18); mirrored to the app profiles. */
  async setBirthYearAsAdmin(
    actor: AuthUser,
    userId: string,
    birthYear: number,
    now = new Date(),
  ): Promise<void> {
    const user = await this.repository.findUser(userId);
    if (!user) throw new NotFoundException('User not found');
    if (now.getUTCFullYear() - birthYear < MIN_AGE) {
      throw new ForbiddenException('Neoqlick is only for people aged 18 or over');
    }
    if (user.birthYear === birthYear) return;
    await this.repository.updateShared(userId, { birthYear }, now);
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
