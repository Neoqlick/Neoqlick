'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { usePathname } from '@/i18n/navigation';
import { realtimeBusy } from '@/components/notifications/busy';
import { refreshCounts, subscribeCounts } from '@/components/notifications/counts-feed';
import { Icon } from '@/components/ui/Icon';
import { leavesPage } from '@/lib/form-dirty';
import { SHELL_ENTRIES, chatsBadge, shellCurrent } from '@/lib/shell-bar';
import { CreateList } from './CreateList';
import styles from './Shell.module.css';

type ShellBarProps = {
  /** How many conversations have something unread, as the server read it (null: not known). */
  chats: number | null;
  /** The route handler asked for fresh counts, shared with the bell; null asks nothing. */
  endpoint: string | null;
};

/** A click the browser follows in this tab: not one that opens another. */
const isPlainClick = (event: MouseEvent | ReactMouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The bar of the app host: Discover, Map, Create, Live and Chats, at the bottom under 64rem and in
 * the header from there. Every entry is a plain link and a full page load, never the router's: a
 * permission (camera, position) and the page's policies belong to the document that was opened. It
 * is the same for everyone and takes nothing about the person but the unread count of Chats. Create
 * opens a sheet; without JavaScript it is a link to a page with the same three actions.
 */
export function ShellBar({ chats, endpoint }: ShellBarProps) {
  const t = useTranslations('Shell');
  const locale = useLocale();
  const pathname = usePathname();
  const current = shellCurrent(pathname);
  // The last count asked, with the server's count it was asked under: a fresh server count wins.
  const [asked, setAsked] = useState<{ under: number | null; chats: number } | null>(null);
  const badge = chatsBadge(asked && asked.under === chats ? asked.chats : chats);
  const sheet = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();

  useEffect(() => {
    if (!endpoint) return;
    const stop = subscribeCounts(endpoint, (body) => {
      const fresh = (body as { chats?: unknown } | null)?.chats;
      if (typeof fresh === 'number') setAsked({ under: chats, chats: fresh });
    });
    // Back from a conversation, the browser can show this very page again with its old count.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) refreshCounts(endpoint);
    };
    window.addEventListener('pageshow', shown);
    return () => {
      stop();
      window.removeEventListener('pageshow', shown);
    };
  }, [endpoint, chats]);

  // The bar is hidden in a call or a broadcast; the header's other links (the logo, the bell, the
  // menu) ask before they end it. In the capture phase, so no handler of a link runs first.
  useEffect(() => {
    const ask = (event: MouseEvent) => {
      if (!isPlainClick(event)) return;
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>(
        '[data-shell-header] a[href]',
      );
      if (!link || !realtimeBusy() || !leavesPage(link, window.location)) return;
      if (window.confirm(t('leaveBusy'))) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', ask, true);
    return () => document.removeEventListener('click', ask, true);
  }, [t]);

  // A tap on the backdrop closes the sheet (Escape and the button do too), and a page the browser
  // kept comes back with it closed.
  useEffect(() => {
    const dialog = sheet.current;
    if (!dialog) return;
    const close = () => dialog.close();
    const outside = (event: MouseEvent) => {
      // The dialog itself is only hit outside its panel.
      if (event.target === dialog) close();
    };
    dialog.addEventListener('click', outside);
    window.addEventListener('pagehide', close);
    return () => {
      dialog.removeEventListener('click', outside);
      window.removeEventListener('pagehide', close);
    };
  }, []);

  function openCreate(event: ReactMouseEvent) {
    const dialog = sheet.current;
    if (!isPlainClick(event) || !dialog || typeof dialog.showModal !== 'function') return;
    event.preventDefault();
    if (dialog.open) return;
    dialog.showModal();
    setOpen(true);
  }

  return (
    <>
      <nav className={styles.bar} aria-label={t('label')} data-print="hide" data-testid="shell-bar">
        <ul className={styles.entries}>
          {SHELL_ENTRIES.map(({ id, href, icon }) => (
            <li key={id} className={styles.item}>
              <a
                href={`/${locale}${href}`}
                className={styles.entry}
                aria-current={current?.id === id ? current.at : undefined}
                {...(id === 'create'
                  ? {
                      ref: opener,
                      onClick: openCreate,
                      'aria-haspopup': 'dialog' as const,
                      'aria-expanded': open,
                    }
                  : {})}
              >
                <span className={styles.icon}>
                  <Icon name={icon} size="lg" />
                  {id === 'chats' && badge ? (
                    <span className={styles.count} aria-hidden="true">
                      {badge.text}
                    </span>
                  ) : null}
                </span>
                <span className={styles.label}>{t(`entries.${id}`)}</span>
                {id === 'chats' && badge ? (
                  <span className="visually-hidden">
                    {', '}
                    {badge.capped ? t('unreadMany') : t('unread', { count: Number(badge.text) })}
                  </span>
                ) : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <dialog
        ref={sheet}
        className={styles.sheet}
        aria-labelledby={titleId}
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
      >
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <h2 id={titleId} className={styles.panelTitle}>
              {t('create.title')}
            </h2>
            <button
              type="button"
              className={styles.close}
              aria-label={t('create.close')}
              onClick={() => sheet.current?.close()}
            >
              <Icon name="close" size="lg" />
            </button>
          </div>
          <CreateList />
        </div>
      </dialog>
    </>
  );
}
