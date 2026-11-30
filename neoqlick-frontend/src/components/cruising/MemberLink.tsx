import type { ComponentPropsWithoutRef } from 'react';
import NextLink from 'next/link';
import { Link } from '@/i18n/navigation';
import { profileHref } from '@/lib/profile-address';

type MemberLinkProps = { nickname: string } & Omit<ComponentPropsWithoutRef<'a'>, 'href'>;

/**
 * A link to a member's profile (architecture 4.2): the short address `/username`, which has no
 * language and so is not a `Link` of the locale-aware router; for a name that equals a page
 * address (an account from before the name was reserved) the profile's own route.
 */
export function MemberLink({ nickname, ...props }: MemberLinkProps) {
  const { href, short } = profileHref('cruising', nickname);
  return short ? <NextLink href={href} {...props} /> : <Link href={href} {...props} />;
}
