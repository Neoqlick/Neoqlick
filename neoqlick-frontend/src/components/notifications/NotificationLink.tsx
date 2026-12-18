'use client';

import type { MouseEvent, ReactNode } from 'react';
import { markEntryReadAction } from '@/lib/notifications-actions';

/**
 * An entry's link to its target on its app's own host (absolute, never prefetched). Opening it
 * marks the entry read first: a plain click waits for that, then goes; a click that opens
 * somewhere else (a new tab, a modifier key) marks it and lets the browser do its own thing.
 * Without JavaScript it is an ordinary link ("Mark all as read" is the form that always works).
 */
export function NotificationLink({
  id,
  href,
  read,
  className,
  children,
}: {
  id: string;
  href: string;
  read: boolean;
  className?: string;
  children: ReactNode;
}) {
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (read) return;
    const elsewhere =
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey;
    if (elsewhere) {
      void markEntryReadAction(id).catch(() => {});
      return;
    }
    event.preventDefault();
    // Never held longer than two seconds: the link always goes.
    void Promise.race([
      markEntryReadAction(id).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]).finally(() => window.location.assign(href));
  }
  return (
    <a href={href} rel="noreferrer" className={className} onClick={onClick}>
      {children}
    </a>
  );
}
