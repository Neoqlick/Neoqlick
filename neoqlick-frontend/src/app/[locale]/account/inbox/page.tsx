import { redirect, unstable_rethrow } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/ui/EmptyState';
import { resolveCruisingLocale } from '@/i18n/locale';
import { Link } from '@/i18n/navigation';
import { accountPath } from '@/lib/account-links';
import { isApiError } from '@/lib/api/errors';
import { getInbox } from '@/lib/api/inbox';
import { requireUser } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import {
  INBOX_APPS,
  activityAt,
  conversationPath,
  inboxHref,
  itemApp,
  parseInboxFilter,
  standingNotes,
  unreadShown,
  type InboxApp,
  type InboxFilter,
  type InboxPage,
} from '@/lib/inbox';
import { inboxAppUrl } from '@/lib/inbox-links';
import inbox from './inbox.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * One list of the person's conversations from Swipe and Cruising. A Server Component that reads
 * the API on every request (nothing is cached, and the page is `noindex` through the account
 * layout): no route handler, no polling, no reply box. Each row is a plain link to the
 * conversation on its app's own host. Rows of two apps are never joined, and no text is shown.
 */
export default async function AccountInboxPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const filter = parseInboxFilter(await searchParams);
  const t = await getTranslations({ locale, namespace: 'AccountSite.inbox' });
  const tp = await getTranslations({ locale, namespace: 'Pagination' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const appName = (app: InboxApp) => tapps(`apps.${app}.name`);
  const href = (next: Partial<InboxFilter>) => inboxHref(next, accountPath('/inbox'));
  const start = { app: filter.app, unread: filter.unread };

  let page: InboxPage | null = null;
  try {
    page = await getInbox(filter);
  } catch (error) {
    // A redirect or a render signal is not ours to swallow, and neither is anything that is not
    // an ApiError (a bug must show). A lost session goes to sign in and comes back here; any other
    // refusal (a cursor the API rejects, the API down) is shown as an error with a way back, never
    // as an empty list.
    unstable_rethrow(error);
    if (!isApiError(error)) throw error;
    if (error.status === 401) {
      redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/account/inbox`)}`);
    }
  }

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
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />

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

      {notes.map((note) => (
        <Alert key={note.app} tone="warning">
          <span className={inbox.note}>
            <span>
              {t(note.state === 'TERMS' ? 'terms' : 'suspended', { app: appName(note.app) })}
            </span>
            <a href={inboxAppUrl(note.app, locale)}>{t('open', { app: appName(note.app) })}</a>
          </span>
        </Alert>
      ))}

      {!page ? (
        <EmptyState
          title={t('errorTitle')}
          body={t('errorBody')}
          icon={null}
          action={
            <Link href={href(start)} prefetch={false} className="link-alone">
              {filter.cursor ? t('newest') : t('refresh')}
            </Link>
          }
        />
      ) : page.items.length === 0 ? (
        <EmptyState
          title={filter.unread ? t('emptyUnreadTitle') : t('emptyTitle')}
          body={filter.unread ? t('emptyUnreadBody') : t('emptyBody')}
          action={
            filter.unread ? (
              <Link href={href({ app: filter.app })} prefetch={false}>
                {t('showAll')}
              </Link>
            ) : undefined
          }
        />
      ) : (
        <ul className={inbox.list}>
          {page.items.map((item) => {
            const app = itemApp(item);
            const unread = unreadShown(item.unread);
            const at = activityAt(item);
            // The link's name, in the spec's order: the app, the name, the count in words, and
            // whether the last message is the person's own. No date, no colour, no text.
            const label = [
              appName(app),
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
                {/* A plain link to the app's own host: absolute, never prefetched. */}
                <a
                  href={inboxAppUrl(app, locale, conversationPath(app, item.id))}
                  rel="noreferrer"
                  aria-label={label}
                  className={`${inbox.row} ${unread ? inbox.rowNew : ''}`}
                >
                  <span className={inbox.app} aria-hidden="true">
                    {appName(app)}
                  </span>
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
      )}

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
    </div>
  );
}
