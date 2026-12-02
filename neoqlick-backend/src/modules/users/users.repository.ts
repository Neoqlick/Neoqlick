import { Injectable } from '@nestjs/common';
import type { Webapp } from '../../common/webapps.js';
import type { Prisma, Role, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { deleteUserRecomputingRatings } from '../cruising/cruising.repository.js';
import { USAGE_INCLUDE, appWhere, type UserWithUsage } from './account-kind.js';

/** Persistence for the admin panel's user management. */
@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    filter: { role?: Role; app?: Webapp; q?: string },
    skip: number,
    take: number,
  ): Promise<{ items: UserWithUsage[]; total: number }> {
    const and: Prisma.UserWhereInput[] = [];
    if (filter.role) and.push({ role: filter.role });
    if (filter.app) and.push(appWhere(filter.app));
    if (filter.q) {
      and.push({
        OR: [
          { name: { contains: filter.q, mode: 'insensitive' } },
          { email: { contains: filter.q, mode: 'insensitive' } },
          { username: { contains: filter.q.replace(/^@/, '').toLowerCase() } },
        ],
      });
    }
    const where: Prisma.UserWhereInput = { AND: and };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        include: USAGE_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total };
  }

  /** Sessions, tokens and the apps' data go with it (cascade). */
  async delete(
    id: string,
    beforeDelete?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await deleteUserRecomputingRatings(this.prisma, id, beforeDelete);
  }

  findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /** With what its apps are worked out from. */
  findWithUsage(id: string): Promise<UserWithUsage | null> {
    return this.prisma.user.findUnique({ where: { id }, include: USAGE_INCLUDE });
  }

  findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  create(data: Prisma.UserUncheckedCreateInput): Promise<UserWithUsage> {
    return this.prisma.user.create({ data, include: USAGE_INCLUDE });
  }

  /** Updates the user; when `revokeSessions` is true, also revokes all of their sessions. */
  async update(
    id: string,
    data: Prisma.UserUpdateInput,
    revokeSessions: boolean,
  ): Promise<UserWithUsage> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id }, data, include: USAGE_INCLUDE });
      if (revokeSessions) {
        await tx.session.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return user;
    });
  }
}
