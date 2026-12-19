'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { bellCount, countsByApp } from '@/lib/notifications';
import { WEBAPPS, type SwitcherSplit, type Webapp } from '@/lib/webapps';
import { realtimeBusy } from '@/components/notifications/busy';
import { refreshCounts, subscribeCounts } from '@/components/notifications/counts-feed';
import styles from './AppSwitcher.module.css';

type AppSwitcherProps = {
  /** `panel`: the button of the header and its panel; `list`: the same list, for the drawer. */
  variant: 'panel' | 'list';
  /** The app this page belongs to, or null on the portal and the account host. */
  current: Webapp | null;
  /** The entered and explore split of the person's own session, or null for the plain list. */
  split: SwitcherSplit | null;
  /** The first count of each app, read on the server (null: shown without counts). */
  counts: Record<Webapp, number> | null;
  /** Each app's home on its host, in the page's language. */
  hrefs: Record<Webapp, string>;
  /** "All apps": the portal's home. */
  portalHref: string;
  /** The route handler asked for fresh counts, or null (anonymous, or no right to ask). */
  endpoint: string | null;
  /** Panel only: shown from 64rem (the drawer has the list below), and which edge it hangs from. */
  fromWide?: boolean;
  align?: 'start' | 'end';
};

/**
 * The app switcher: a list of the three apps for a signed-in person (the ones entered first, with
 * their unread counts, then the ones to explore) or a plain list of the three. Links are plain
 * addresses of the apps' own hosts (no prefetch, no query): the target host signs the person in
 * by single sign-on. Counts refresh every minute and when the panel opens, through the route
 * handler the bell asks too; a failure leaves what is shown. The count is text in the link's name
 * ("Swipe, 3 unread"), never colour or a dot alone.
 */
export function AppSwitcher({
  variant,
  current,
  split,
  counts,
  hrefs,
  portalHref,
  endpoint,
  fromWide = false,
  align = 'end',
}: AppSwitcherProps) {
  const t = useTranslations('AppSwitcher');
  const key = counts ? JSON.stringify(counts) : '';
  // The last counts asked, with the server's counts they were asked under: a fresh render wins.
  const [asked, setAsked] = useState<{ key: string; counts: Record<Webapp, number> } | null>(null);
  // A poll can bring the counts even when the first read failed (`counts` null).
  const shown = split ? (asked && asked.key === key ? asked.counts : counts) : null;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!endpoint || !split) return;
    return subscribeCounts(endpoint, (body) => {
      const fresh = countsByApp(body);
      if (fresh) setAsked({ key, counts: fresh });
    });
  }, [endpoint, split, key]);

  // The panel opening asks at once...
  useEffect(() => {
    if (variant !== 'panel' || !open || !endpoint || !split) return;
    refreshCounts(endpoint);
  }, [variant, open, endpoint, split]);

  // ...and puts the focus on the first link, only when it opens (a re-render never moves it).
  useEffect(() => {
    if (variant !== 'panel' || !open) return;
    panel.current?.querySelector<HTMLElement>('a')?.focus();
  }, [variant, open]);

  // The drawer opening (its <dialog> gets `open`) asks at once too.
  useEffect(() => {
    const dialog = list.current?.closest('dialog');
    if (variant !== 'list' || !dialog || !endpoint || !split) return;
    const watch = new MutationObserver(() => {
      if (dialog.open) refreshCounts(endpoint);
    });
    watch.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    return () => watch.disconnect();
  }, [variant, endpoint, split]);

  // Escape closes the panel and gives the focus back to the button; a click or the focus
  // outside closes it and leaves the focus where it went.
  useEffect(() => {
    if (variant !== 'panel' || !open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
    };
    const wrapper = root.current;
    wrapper?.addEventListener('keydown', escape);
    const away = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      wrapper?.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, [variant, open]);

  // Leaving a call or a Live asks first: those screens set the busy mark that this reads (a
  // recording would too, once there is one). The form guard of the pages does not cover this.
  const leave = (event: MouseEvent<HTMLAnchorElement>) => {
    if (realtimeBusy() && !window.confirm(t('leaveBusy'))) event.preventDefault();
  };

  const entry = (app: Webapp, withBody: boolean) => {
    const name = t(`apps.${app}.name`);
    // Only the apps the person has entered have a count; the ones to explore have none.
    const unread = withBody ? 0 : (shown?.[app] ?? 0);
    const badge = bellCount(unread);
    const body = withBody ? <span className={styles.body}>{t(`apps.${app}.body`)}</span> : null;
    const head = (
      <span className={styles.head}>
        <span className={styles.name}>{name}</span>
        {badge ? (
          <span className={styles.count} aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </span>
    );
    if (app === current) {
      // The count is said in words (the visible number is hidden from screen readers).
      return (
        <span className={styles.item} aria-current="true">
          {badge ? (
            <>
              <span aria-hidden="true">{head}</span>
              <span className="visually-hidden">
                {unread > 99 ? t('unreadMany', { name }) : t('unread', { name, count: unread })}
              </span>
            </>
          ) : (
            head
          )}
          {body}
        </span>
      );
    }
    return (
      <a
        href={hrefs[app]}
        className={styles.item}
        aria-label={
          badge
            ? unread > 99
              ? t('unreadMany', { name })
              : t('unread', { name, count: unread })
            : undefined
        }
        onClick={leave}
        data-umami-event="app-switcher"
        data-umami-event-to={app}
      >
        {head}
        {body}
      </a>
    );
  };

  const group = (id: string, heading: string, apps: Webapp[], withBody: boolean) =>
    apps.length > 0 ? (
      <section className={styles.group} aria-labelledby={`${panelId}-${id}`} key={id}>
        <h2 id={`${panelId}-${id}`} className={styles.heading}>
          {heading}
        </h2>
        <ul className={styles.list}>
          {apps.map((app) => (
            <li key={app}>{entry(app, withBody)}</li>
          ))}
        </ul>
      </section>
    ) : null;

  const nav = (
    <nav aria-label={t('button')} className={styles.nav}>
      {split ? (
        <>
          {group('yours', t('yours'), split.entered, false)}
          {group('explore', t('explore'), split.explore, true)}
        </>
      ) : (
        group('all', t('button'), [...WEBAPPS], true)
      )}
      <ul className={styles.list}>
        <li>
          <a
            href={portalHref}
            className={styles.item}
            onClick={leave}
            data-umami-event="app-switcher"
            data-umami-event-to="all"
          >
            <span className={styles.name}>{t('all')}</span>
          </a>
        </li>
      </ul>
    </nav>
  );

  if (variant === 'list') {
    return (
      <div ref={list} className={styles.drawerList}>
        {nav}
      </div>
    );
  }

  return (
    <div ref={root} className={fromWide ? `${styles.root} ${styles.fromWide}` : styles.root}>
      <button
        ref={button}
        type="button"
        className={styles.button}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={t('button')}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={styles.full}>{t('button')}</span>
        <span className={styles.short}>{t('buttonShort')}</span>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M6 9l6 6 6-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <div
        ref={panel}
        id={panelId}
        hidden={!open}
        className={align === 'start' ? `${styles.panel} ${styles.panelStart}` : styles.panel}
      >
        {nav}
      </div>
    </div>
  );
}
