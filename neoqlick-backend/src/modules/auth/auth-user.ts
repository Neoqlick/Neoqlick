import type { AuthUser } from '../../common/types/auth-user.js';
import type { User } from '../../generated/prisma/client.js';

export function toAuthUser(
  user: Pick<User, 'id' | 'email' | 'name' | 'role'> & {
    username?: string | null;
    avatarKey?: string | null;
  },
): AuthUser {
  const base: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role };
  if (user.username !== undefined) base.username = user.username;
  if (user.avatarKey !== undefined) base.avatar = user.avatarKey;
  return base;
}
