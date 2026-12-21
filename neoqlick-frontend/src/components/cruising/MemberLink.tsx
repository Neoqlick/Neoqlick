'use client';

import type { ComponentPropsWithoutRef } from 'react';
import NextLink from 'next/link';
import { Link } from '@/i18n/navigation';
import { useOwnHost } from '@/i18n/webapp-context';
import { profileHref } from '@/lib/profile-address';

type MemberLinkProps = { nickname: string } & Omit<ComponentPropsWithoutRef<'a'>, 'href'>;

/**
 * A link to a member's profile: the short address `/username`, which has no
 * language and so is not a `Link` of the locale-aware router; for a name that equals a page
 * address (an account from before the name was reserved), and on the app host, the profile's own
 * route.
 */
export function MemberLink({ nickname, ...props }: MemberLinkProps) {
  const { href, short } = profileHref('cruising', nickname, useOwnHost());
  // No prefetch: an address with no language answers in the visitor's language at the moment, and
  // the router's cache would hand one language's page to another.
  return short ? (
    <NextLink href={href} prefetch={false} {...props} />
  ) : (
    <Link href={href} {...props} />
  );
}
