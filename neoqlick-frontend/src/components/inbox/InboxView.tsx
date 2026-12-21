import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/ui/EmptyState';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { formatDateTime } from '@/lib/format';
import {
  INBOX_APPS,
  activityAt,
  inboxHref,
  itemApp,
  standingNotes,
  unreadShown,
  type InboxApp,
  type InboxFilter,
  type InboxItem,
  type InboxPage,
} from '@/lib/inbox';
import inbox from './inbox.module.css';

type InboxViewProps = {
  locale: AppLocale;
  /** The page of rows, or null when it could not be read (shown as an error, never as empty). */
  page: InboxPage | null;
  filter: InboxFilter;
  /** The page's own address, locale-less, that the filters and "Load more" are built on. */
  base: string;
  /** Where a row's conversation opens: a plain address, never prefetched. */
  rowHref: (item: InboxItem) => string;
  /** Where the line of an app with old terms or a suspension leads. */
  appHref: (app: InboxApp) => string;
  /**
   * Whether there are apps to tell apart: the filters and each row's app. False for a person of
   * one app or none, whose page then names no other.
   */
  byApp?: boolean;
  /**
   * The empty state of the whole list, in each page's own words; null shows none (a line above says
   * why nothing is listed).
   */
  empty: { title: string; body: string; action?: ReactNode } | null;
  errorTitle: string;
};

/**
 * The list of a person's conversations, for the account host's inbox and the app host's Chats.
 * Rows of two apps are never joined, and no text of a message is shown.
 */
export async function InboxView({
  locale,
  page,
  filter,
  base,
  rowHref,
  appHref,
  byApp = true,
  empty,
  errorTitle,
}: InboxViewProps) {
  const t = await getTranslations({ locale, namespace: 'AccountSite.inbox' });
  const tp = await getTranslations({ locale, namespace: 'Pagination' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const appName = (app: InboxApp) => tapps(`apps.${app}.name`);
  const href = (next: Partial<InboxFilter>) => inboxHref(next, base);
  const start = { app: filter.app, unread: filter.unread };

  const chips = [
    { key: 'all', label: t('filters.all'), to: href({ unread: filter.unread }), on: !filter.app },
    ...INBOX_APPS.map((app) => ({
      key: app,
      label: t(`filters.${app}`),
      to: href({ app, unread: filter.unread }),
      on: filter.app === app,
    })),
  ];
  const unreadChip = {
    label: t('filters.unread'),
    to: href({ app: filter.app, unread: !filter.unread }),
    on: filter.unread,
  };
  const notes = page ? standingNotes(page.apps, filter) : [];

  return (
    <>
      {byApp ? (
        <div className={inbox.filters}>
          <nav aria-label={t('filterLabel')}>
            <ul className={inbox.group}>
              {chips.map((chip) => (
                <li key={chip.key}>
                  <Link
                    href={chip.to}
                    prefetch={false}
                    className={`${inbox.chip} ${chip.on ? inbox.chipOn : ''}`}
                    aria-current={chip.on ? 'true' : undefined}
                  >
                    {chip.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label={t('unreadFilterLabel')}>
            <ul className={inbox.group}>
              <li>
                <Link
                  href={unreadChip.to}
                  prefetch={false}
                  className={`${inbox.chip} ${unreadChip.on ? inbox.chipOn : ''}`}
                  aria-current={unreadChip.on ? 'true' : undefined}
                >
                  {unreadChip.label}
                </Link>
              </li>
            </ul>
          </nav>
          <Link href={href(start)} prefetch={false} className="link-alone">
            {t('refresh')}
          </Link>
        </div>
      ) : null}

      {notes.map((note) => (
        <Alert key={note.app} tone="warning">
          <span className={inbox.note}>
            <span>
              {t(note.state === 'TERMS' ? 'terms' : 'suspended', { app: appName(note.app) })}
            </span>
            <a href={appHref(note.app)}>{t('open', { app: appName(note.app) })}</a>
          </span>
        </Alert>
      ))}

      {!page ? (
        <EmptyState
          title={errorTitle}
          body={t('errorBody')}
          icon={null}
          action={
            <Link href={href(start)} prefetch={false} className="link-alone">
              {filter.cursor ? t('newest') : t('refresh')}
            </Link>
          }
        />
      ) : page.items.length > 0 ? (
        <ul className={inbox.list}>
          {page.items.map((item) => {
            const app = itemApp(item);
            const unread = unreadShown(item.unread);
            const at = activityAt(item);
            // The link's name, in the spec's order: the app, the name, the count in words, and
            // whether the last message is the person's own. No date, no colour, no text.
            const label = [
              byApp ? appName(app) : null,
              item.name,
              unread
                ? unread.capped
                  ? t('unreadMore')
                  : t('unread', { count: Number(unread.text) })
                : null,
              item.mine ? t('youReplied') : null,
            ]
              .filter(Boolean)
              .join(', ');
            return (
              <li key={`${item.app}:${item.id}`}>
                {/* A plain link, a page load of its own: never prefetched. */}
                <a
                  href={rowHref(item)}
                  rel="noreferrer"
                  aria-label={label}
                  className={`${inbox.row} ${unread ? inbox.rowNew : ''}`}
                >
                  {byApp ? (
                    <span className={inbox.app} aria-hidden="true">
                      {appName(app)}
                    </span>
                  ) : null}
                  <span className={inbox.name} aria-hidden="true">
                    {item.name}
                  </span>
                  <span className={inbox.meta} aria-hidden="true">
                    {unread ? (
                      <span className={inbox.badge}>
                        {t('new')} · {unread.text}
                      </span>
                    ) : null}
                    {item.mine ? <span>{t('youReplied')}</span> : null}
                    <time dateTime={at}>{formatDateTime(at, locale)}</time>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      ) : filter.unread ? (
        <EmptyState
          title={t('emptyUnreadTitle')}
          body={t('emptyUnreadBody')}
          action={
            <Link href={href({ app: filter.app })} prefetch={false}>
              {t('showAll')}
            </Link>
          }
        />
      ) : empty ? (
        <EmptyState title={empty.title} body={empty.body} action={empty.action} />
      ) : null}

      {page && (page.nextCursor || filter.cursor) ? (
        <nav className={inbox.more} aria-label={tp('label')}>
          {filter.cursor ? (
            <Link href={href(start)} prefetch={false} className="link-alone">
              {t('newest')}
            </Link>
          ) : null}
          {page.nextCursor ? (
            <Link href={href({ ...start, cursor: page.nextCursor })} prefetch={false}>
              {t('loadMore')}
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
