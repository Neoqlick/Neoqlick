import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { pageToSkipTake, paginate, type Paginated } from '../../common/types/paginated.js';
import {
  toAccountLocale,
  toDbLocale,
  type AccountLocale,
} from '../../common/schemas/common.schemas.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { AccountProfileService } from '../auth/account-profile.service.js';
import { PasswordBreachService } from '../auth/password-breach.service.js';
import { PasswordService } from '../auth/password.service.js';
import type { Webapp } from '../../common/webapps.js';
import { appsOf, signupAppOf, type UserWithUsage } from './account-kind.js';
import { UsersRepository } from './users.repository.js';
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from './users.schemas.js';

export type AdminUser = AuthUser & {
  isActive: boolean;
  /** The account's language, all seven. */
  locale: AccountLocale;
  /** Only the year, never the date. */
  birthYear: number | null;
  /** The apps it signed up from or uses. */
  apps: Webapp[];
  /** The app it signed up from; null when it signed up on the account host or was created by the team. */
  signupApp: Webapp | null;
  createdAt: string;
};

export function toAdminUser(user: UserWithUsage): AdminUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    username: user.username,
    role: user.role,
    isActive: user.isActive,
    locale: toAccountLocale(user.locale),
    birthYear: user.birthYear,
    apps: appsOf(user),
    signupApp: signupAppOf(user),
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly repository: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly activity: ActivityService,
    private readonly breaches: PasswordBreachService,
    private readonly adultSafety: AdultSafetyService,
    private readonly profiles: AccountProfileService,
    private readonly adultEvents: AdultEvents,
  ) {}

  async list(query: ListUsersQuery): Promise<Paginated<AdminUser>> {
    const { skip, take } = pageToSkipTake(query.page, query.pageSize);
    const { items, total } = await this.repository.list(
      { role: query.role, app: query.app, q: query.q },
      skip,
      take,
    );
    return paginate(items.map(toAdminUser), total, query.page, query.pageSize);
  }

  /** Creates an account (a team administrator or a member) with the password the admin chose. */
  async create(actor: AuthUser, input: CreateUserInput): Promise<AdminUser> {
    const email = input.email.trim().toLowerCase();
    if (await this.repository.findByEmail(email)) {
      throw new ConflictException('A user with this email already exists');
    }
    await this.breaches.assertNotBreached(input.password, 'password');
    const user = await this.repository.create({
      email,
      name: input.name,
      role: input.role,
      locale: toDbLocale(input.locale),
      passwordHash: await this.passwords.hash(input.password),
    });
    await this.activity.record(actor, {
      action: 'user.created',
      targetId: user.id,
      targetLabel: user.email,
      details: { role: user.role },
    });
    return toAdminUser(user);
  }

  async get(id: string): Promise<AdminUser> {
    const user = await this.repository.findWithUsage(id);
    if (!user) throw new NotFoundException('User not found');
    return toAdminUser(user);
  }

  /** Deletes the account and what hangs from it (sessions, the apps' data); not your own. */
  async delete(actor: AuthUser, id: string): Promise<void> {
    const user = await this.repository.findById(id);
    if (!user) throw new NotFoundException('User not found');
    if (actor.id === id) throw new BadRequestException('You cannot delete your own account');
    // 18+ apps: an email hash stays after a serious suspension, serious cases
    // detach atomically inside the deletion transaction, and the verification photo goes.
    const photo = await this.adultSafety.beforeAccountDeletion(id, user.email);
    await this.repository.delete(id, this.adultSafety.accountDeletionCallback(id));
    await this.adultSafety.afterAccountDeletion(id, photo, user.email);
    await this.activity.record(actor, {
      action: 'user.deleted',
      targetId: id,
      targetLabel: user.email,
      details: { role: user.role },
    });
  }

  async update(actor: AuthUser, id: string, input: UpdateUserInput): Promise<AdminUser> {
    const existing = await this.repository.findById(id);
    if (!existing) throw new NotFoundException('User not found');

    if (actor.id === id && input.isActive === false) {
      throw new BadRequestException('You cannot deactivate your own account');
    }
    if (actor.id === id && input.role !== undefined && input.role !== existing.role) {
      throw new BadRequestException('You cannot change your own role');
    }

    const data: Prisma.UserUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.role !== undefined) data.role = input.role;
    if (input.isActive !== undefined) data.isActive = input.isActive;
    if (input.locale !== undefined) data.locale = toDbLocale(input.locale);
    if (input.password !== undefined) {
      await this.breaches.assertNotBreached(input.password, 'password');
      data.passwordHash = await this.passwords.hash(input.password);
    }

    // Every refusal comes before the first write.
    if (input.birthYear !== undefined) {
      await this.profiles.setBirthYearAsAdmin(actor, id, input.birthYear);
      if (Object.keys(input).length === 1) return this.get(id);
    }

    // Deactivation, a password reset or a role change ends every existing session.
    const revokeSessions =
      input.isActive === false ||
      input.password !== undefined ||
      (input.role !== undefined && input.role !== existing.role);

    const user = await this.repository.update(id, data, revokeSessions);
    // Deactivated: whoever holds something of the account in memory (a Live, a call) lets go.
    if (input.isActive === false && existing.isActive) {
      this.adultEvents.standing.next({ userId: id, scope: 'ALL', cause: 'DEACTIVATED' });
    }
    // What changed, without the password itself.
    const details: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== existing.name) details.name = input.name;
    if (input.role !== undefined && input.role !== existing.role) details.role = input.role;
    if (input.isActive !== undefined && input.isActive !== existing.isActive) {
      details.isActive = input.isActive;
    }
    if (input.locale !== undefined && toDbLocale(input.locale) !== existing.locale) {
      details.locale = input.locale;
    }
    if (input.password !== undefined) details.passwordReset = true;
    await this.activity.record(actor, {
      action: 'user.updated',
      targetId: id,
      targetLabel: user.email,
      details: Object.keys(details).length > 0 ? details : undefined,
    });
    return toAdminUser(user);
  }
}
