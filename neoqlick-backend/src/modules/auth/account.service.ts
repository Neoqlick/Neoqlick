import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SwipeSocialService } from '../swipe/swipe-social.service.js';
import {
  toApiLocale,
  toDbLocale,
  type AccountLocale,
  type ApiLocale,
} from '../../common/schemas/common.schemas.js';
import { DISPOSABLE_EMAIL_ERROR, isDisposableEmail } from '../../common/disposable-email.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { User } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService, type MailMessage } from '../mail/mail.service.js';
import {
  accountDeletedEmail,
  emailChangeConfirmEmail,
  emailChangedNoticeEmail,
} from './account-emails.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { AccountRepository } from './account.repository.js';
import { AvatarStorage, processAvatar } from './avatar.storage.js';
import { normalizeUsername, UsernameService } from './username.service.js';
import { hashRefreshToken, toAuthUser } from './auth.service.js';
import { PasswordService } from './password.service.js';

/** How long the link that confirms a new email works. */
export const EMAIL_CHANGE_TTL_HOURS = 24;

/** What people do with their own account: name, email, a copy of their data, deleting it. */
/** How many account activity entries the account site shows. */
const ACTIVITY_SHOWN = 30;

export interface AccountActivity {
  action: string;
  at: string;
  details: Record<string, unknown> | null;
}

export interface AccountApp {
  app: 'admin' | 'videochat' | 'swipe' | 'cruising';
  count: number;
}

@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly repository: AccountRepository,
    private readonly passwords: PasswordService,
    private readonly config: AppConfigService,
    private readonly mail: MailService,
    private readonly activity: ActivityService,
    private readonly avatars: AvatarStorage,
    private readonly usernames: UsernameService,
    private readonly adultSafety: AdultSafetyService,
    private readonly adultVerification: AdultVerificationService,
    private readonly modules: ModuleRef,
  ) {}

  /** Sets the profile photo (re-encoded to a 256×256 WebP); the old file is deleted. */
  async setAvatar(userId: string, data: Buffer | undefined): Promise<AuthUser> {
    const user = await this.activeUser(userId);
    if (!data || data.length === 0) {
      throw new BadRequestException('Send the image in a multipart field called "file"');
    }
    const image = await processAvatar(data);
    if (!image) throw new BadRequestException('Only PNG, JPEG and WebP photos are accepted');
    const key = await this.avatars.write(image);
    let updated: User;
    try {
      updated = await this.repository.updateProfile(userId, { avatarKey: key });
    } catch (error) {
      await this.avatars.remove(key);
      throw error;
    }
    await this.avatars.remove(user.avatarKey);
    return toAuthUser(updated);
  }

  async removeAvatar(userId: string): Promise<AuthUser> {
    const user = await this.activeUser(userId);
    if (!user.avatarKey) return toAuthUser(user);
    const updated = await this.repository.updateProfile(userId, { avatarKey: null });
    await this.avatars.remove(user.avatarKey);
    return toAuthUser(updated);
  }

  async updateMe(
    userId: string,
    input: { name?: string; locale?: AccountLocale },
  ): Promise<AuthUser> {
    await this.activeUser(userId);
    const user = await this.repository.updateProfile(userId, {
      name: input.name,
      locale: input.locale ? toDbLocale(input.locale) : undefined,
    });
    return toAuthUser(user);
  }

  async usernameAvailable(userId: string, raw: string) {
    const username = normalizeUsername(raw);
    const reason = await this.usernames.problem(userId, username);
    return reason ? { username, available: false, reason } : { username, available: true };
  }

  /** Chooses or changes the caller's username; sending the current one syncs the apps' names. */
  async setUsername(userId: string, username: string | null): Promise<AuthUser> {
    const user = await this.usernames.claim(userId, username);
    // The name on the 18+ apps' verification paper must still be one of the account's.
    await this.adultVerification.nameChanged(userId);
    return user;
  }

  /** Emails a confirmation link to the new address; the account keeps its email until then. */
  async requestEmailChange(
    userId: string,
    input: { email: string; password: string; locale: ApiLocale },
  ): Promise<void> {
    const user = await this.activeUser(userId);
    await this.checkPassword(user, input.password);
    const email = input.email.trim().toLowerCase();
    if (isDisposableEmail(email)) {
      throw new BadRequestException({ errors: [DISPOSABLE_EMAIL_ERROR] });
    }
    if (email === user.email) {
      throw new BadRequestException({
        errors: [{ path: 'email', message: 'This is already your email' }],
      });
    }
    if (await this.repository.emailTaken(email)) {
      throw new ConflictException('This email already has an account');
    }

    const token = randomBytes(32).toString('base64url');
    await this.repository.replaceEmailChange(
      user.id,
      email,
      hashRefreshToken(token),
      new Date(Date.now() + EMAIL_CHANGE_TTL_HOURS * 3_600_000),
    );
    const link = `${this.config.accountUrl}/${input.locale}/confirm-email?token=${token}`;
    this.send(
      emailChangeConfirmEmail(
        user,
        email,
        link,
        input.locale,
        EMAIL_CHANGE_TTL_HOURS,
        this.config.siteUrl,
      ),
    );
  }

  /** The emailed link: the account moves to the new address and every session ends. */
  async confirmEmailChange(token: string): Promise<{ email: string }> {
    const result = await this.repository.confirmEmailChange(hashRefreshToken(token));
    if (result.status === 'invalid') {
      throw new BadRequestException('This link is invalid or has expired');
    }
    if (result.status === 'taken') {
      throw new ConflictException('This email already has an account');
    }
    const { user, oldEmail } = result;
    await this.activity.record(toAuthUser(user), {
      action: 'account.email_changed',
      targetId: user.id,
      targetLabel: user.email,
      details: { from: oldEmail },
    });
    this.send(
      emailChangedNoticeEmail(
        user,
        oldEmail,
        user.email,
        toApiLocale(user.locale),
        this.config.siteUrl,
      ),
    );
    return { email: user.email };
  }

  /**
   * Whether Flash is open to the caller (switch, stage, kill): what they opened is exported only then.
   * The Swipe module is looked up when asked, not imported, so Auth never depends on Swipe.
   */
  private async flashOpenFor(caller: AuthUser): Promise<boolean> {
    const social = this.modules.get(SwipeSocialService, { strict: false });
    return social.isOn('FLASH', caller);
  }

  /** A copy of everything the platform keeps about the caller (GDPR access and portability). */
  async export(caller: AuthUser) {
    const user = await this.activeUser(caller.id);
    return {
      exportedAt: new Date().toISOString(),
      by: 'Neoqlick',
      ...(await this.repository.export(user.id, { flashOpen: await this.flashOpenFor(caller) })),
    };
  }

  /**
   * Deletes the caller's account and the person's data in the three apps. Admins are deleted by
   * another admin.
   */
  async deleteMe(userId: string, password: string): Promise<void> {
    const user = await this.activeUser(userId);
    await this.checkPassword(user, password);
    if (user.role === 'ADMIN') {
      throw new ForbiddenException('Admin accounts are deleted by another admin');
    }
    // Recorded first (the log's link to the account is cleared with it), without who it was.
    await this.activity.record(
      { ...toAuthUser(user), name: 'Deleted account', email: '' },
      { action: 'account.deleted', targetId: user.id, details: { role: user.role } },
    );
    // 18+ apps: an email hash stays after a serious suspension, serious cases
    // detach atomically inside the deletion transaction, and the verification photo goes.
    await this.adultSafety.beforeAccountDeletion(user.id, user.email);
    await this.repository.delete(user.id, this.adultSafety.accountDeletionCallback(user.id));
    this.adultSafety.afterAccountDeletion(user.id);
    await this.avatars.remove(user.avatarKey);
    this.send(accountDeletedEmail(user, toApiLocale(user.locale), this.config.siteUrl));
  }

  /** The last entries of the caller's own account activity, for the account site. */
  async ownActivity(userId: string): Promise<{ items: AccountActivity[] }> {
    const rows = await this.repository.ownActivity(userId, ACTIVITY_SHOWN);
    return {
      items: rows.map((row) => ({
        action: row.action,
        at: row.createdAt.toISOString(),
        details: (row.details ?? null) as Record<string, unknown> | null,
      })),
    };
  }

  /** The apps the caller uses (the account site's "Your apps"), and the admin panel for admins. */
  async apps(caller: AuthUser): Promise<{ items: AccountApp[] }> {
    const usage = await this.repository.appsUsage(caller.id);
    const items: AccountApp[] = [];
    if (caller.role === 'ADMIN') items.push({ app: 'admin', count: 0 });
    if (usage.videochat > 0) items.push({ app: 'videochat', count: 0 });
    if (usage.swipe > 0) items.push({ app: 'swipe', count: 0 });
    if (usage.cruising > 0) items.push({ app: 'cruising', count: 0 });
    return { items };
  }

  private async activeUser(userId: string): Promise<User> {
    const user = await this.repository.findById(userId);
    if (!user || !user.isActive) throw new UnauthorizedException('Account not available');
    return user;
  }

  /** 400 with a field error, not 401: the caller is signed in, they just mistyped it. */
  private async checkPassword(user: User, password: string): Promise<void> {
    if (!(await this.passwords.verify(user.passwordHash, password))) {
      throw new BadRequestException({
        errors: [{ path: 'password', message: 'Password is incorrect' }],
      });
    }
  }

  private send(message: MailMessage): void {
    this.mail.send(message).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to send an account email: ${reason}`);
    });
  }
}
