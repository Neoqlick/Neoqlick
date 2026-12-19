'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Link } from '@/i18n/navigation';

/** A match's row link: it says `aria-current` while that chat is the open one. */
export function MatchLink({
  href,
  id,
  className,
  children,
}: {
  href: string;
  id: string;
  className?: string;
  children: ReactNode;
}) {
  const open = (usePathname() ?? '').endsWith(`/matches/${id}`);
  return (
    <Link href={href} className={className} aria-current={open ? 'page' : undefined}>
      {children}
    </Link>
  );
}
