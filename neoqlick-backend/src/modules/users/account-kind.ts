import { WEBAPPS, type Webapp } from '../../common/webapps.js';
import type { Prisma, User } from '../../generated/prisma/client.js';

/** The accounts that signed up from the app or use it. */
export function appWhere(app: Webapp): Prisma.UserWhereInput {
  const uses: Record<Webapp, Prisma.UserWhereInput> = {
    videochat: { videochatProfile: { isNot: null } },
    swipe: { swipeProfile: { isNot: null } },
    cruising: { cruisingProfile: { isNot: null } },
  };
  return { OR: [{ signupApp: app }, uses[app]] };
}

/** What the apps of an account are worked out from. */
export const USAGE_INCLUDE = {
  videochatProfile: { select: { userId: true } },
  swipeProfile: { select: { userId: true } },
  cruisingProfile: { select: { userId: true } },
} satisfies Prisma.UserInclude;

export type UserWithUsage = Prisma.UserGetPayload<{ include: typeof USAGE_INCLUDE }>;

/** The apps the account signed up from or uses, in the order of WEBAPPS. */
export function appsOf(user: UserWithUsage): Webapp[] {
  const uses: Record<Webapp, boolean> = {
    videochat: user.videochatProfile !== null,
    swipe: user.swipeProfile !== null,
    cruising: user.cruisingProfile !== null,
  };
  return WEBAPPS.filter((app) => uses[app] || user.signupApp === app);
}

/** The app it signed up from, when it is one we still know. */
export function signupAppOf(user: Pick<User, 'signupApp'>): Webapp | null {
  return (WEBAPPS as readonly string[]).includes(user.signupApp ?? '')
    ? (user.signupApp as Webapp)
    : null;
}
