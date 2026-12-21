import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { getNotificationPreferences, listNotifications } from '@/lib/api/notifications';
import { formatDateTime, SITE_TIME_ZONE } from '@/lib/format';
import {
  apiApp,
  centreHref,
  dayHeading,
  knownTimeZone,
  isKnownKind,
  notificationCount,
  notificationsHref,
  notificationTarget,
  verificationOutcome,
  webApp,
  type CentreFilter,
  type NotificationItem,
} from '@/lib/notifications';
import { markAllReadAction } from '@/lib/notifications-actions';
import { onShellHost } from '@/lib/shell-request';
import { webappUrl } from '@/lib/webapp-seo';
import type { Webapp } from '@/lib/webapps';
import { NotificationLink } from './NotificationLink';
import styles from './Notifications.module.css';
import { localeFor } from '@/lib/locales';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

/** What an entry says: built from its kind and data (and the name the app lets us show). */
export function entryText(t: Translator, item: NotificationItem): string | null {
  if (!isKnownKind(item.app, item.kind)) return null;
  if (item.app === 'CRUISING' && item.kind === 'VERIFICATION_DECIDED') {
    return t(`verification.${verificationOutcome(item)}` as never);
  }
  return t(
    `kinds.${item.app}.${item.kind}` as never,
    {
      count: notificationCount(item),
      hasName: item.actor ? 'true' : 'false',
      name: item.actor?.name ?? '',
    } as never,
  );
}

/**
 * An entry's target: absolute on its own app's host, in a language the host speaks, or on the app
 * host (`onShell`) its address there.
 */
export function entryUrl(item: NotificationItem, locale: AppLocale, onShell = false): string {
  const app = webApp(item.app);
  if (onShell) return `/${locale}/${app}${notificationTarget(item)}`;
  return webappUrl(app, localeFor(app, locale), notificationTarget(item));
}

/**
 * The notification centre of an app's host: its entries (or every app's, with `?app=all`),
 * newest first, days as headings, each entry one link to its target on that app's own host.
 * Unread ones say "New"; "Mark all as read" is a form that works without JavaScript; "Load more"
 * is a link carrying the cursor. Nothing here is cached or indexed.
 */
export async function NotificationsCentre({
  app,
  locale,
  filter,
  withHeading = true,
}: {
  app: Webapp;
  locale: AppLocale;
  filter: CentreFilter;
  /** False where the page already has its own title (Cruising's, with its winks and visitors). */
  withHeading?: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'Notifications' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const tp = await getTranslations({ locale, namespace: 'Pagination' });
  const base = notificationsHref(app);
  const href = (next: Partial<CentreFilter>) => centreHref(next, base);
  const onShell = await onShellHost();

  let page: Awaited<ReturnType<typeof listNotifications>> | null = null;
  try {
    page = await listNotifications({
      app: filter.scope === 'all' ? undefined : apiApp(app),
      cursor: filter.cursor,
    });
  } catch {
    // Shown as an error with a way to try again, never as an empty list.
  }

  // The times and the day groups use one zone: the person's own when they have set one.
  const zone = knownTimeZone(
    await getNotificationPreferences()
      .then((preferences) => preferences.settings.timeZone)
      .catch(() => null),
    SITE_TIME_ZONE,
  );
  const now = new Date();
  const groups = (['today', 'earlier'] as const)
    .map((key) => ({
      key,
      items: (page?.items ?? []).filter((item) => dayHeading(item.createdAt, now, zone) === key),
    }))
    .filter((group) => group.items.length > 0);
  const anyUnread = page?.items.some((item) => !item.read) ?? false;

  return (
    <div className={styles.page}>
      {withHeading ? (
        <>
          <h1 className={styles.heading}>{t('title')}</h1>
          <p className={styles.time}>{t('lead')}</p>
        </>
      ) : null}

      <nav aria-label={t('scopeLabel')} className={styles.scope}>
        <ul className={styles.list}>
          <li>
            <Link
              href={href({ scope: 'app' })}
              prefetch={false}
              className={styles.link}
              aria-current={filter.scope === 'app' ? 'true' : undefined}
            >
              {t('scopeApp', { app: tapps(`apps.${app}.name` as never) })}
            </Link>
          </li>
          <li>
            <Link
              href={href({ scope: 'all' })}
              prefetch={false}
              className={styles.link}
              aria-current={filter.scope === 'all' ? 'true' : undefined}
            >
              {t('scopeAll')}
            </Link>
          </li>
        </ul>
      </nav>

      {anyUnread ? (
        <form action={markAllReadAction.bind(null, app, filter.scope)}>
          <SubmitButton variant="secondary" size="sm" pendingLabel={t('marking')}>
            {t('markAllRead')}
          </SubmitButton>
        </form>
      ) : null}

      {!page ? (
        <EmptyState
          title={t('errorTitle')}
          body={t('errorBody')}
          icon={null}
          action={
            <Link href={href({ scope: filter.scope })} prefetch={false} className="link-alone">
              {filter.cursor ? t('newest') : t('refresh')}
            </Link>
          }
        />
      ) : page.items.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t(`emptyBody.${app}` as never)}
          action={<Button href={`/${app}`}>{t('emptyAction')}</Button>}
        />
      ) : (
        groups.map((group) => (
          <section key={group.key} aria-labelledby={`day-${group.key}`}>
            <h2 id={`day-${group.key}`} className={styles.day}>
              {t(group.key)}
            </h2>
            <ul className={styles.list}>
              {group.items.map((item) => {
                const text = entryText(t, item);
                if (!text) return null;
                return (
                  <li
                    key={item.id}
                    className={`${styles.entry} ${item.read ? '' : styles.entryNew}`}
                  >
                    <NotificationLink
                      id={item.id}
                      href={entryUrl(item, locale, onShell)}
                      read={item.read}
                      className={styles.link}
                    >
                      {item.read ? null : <span className={styles.newTag}>{t('unread')}</span>}
                      <span>{text}</span>
                      {filter.scope === 'all' ? (
                        <span className={styles.appTag}>
                          {tapps(`apps.${webApp(item.app)}.name` as never)}
                        </span>
                      ) : null}
                    </NotificationLink>
                    <time dateTime={item.createdAt} className={styles.time}>
                      {formatDateTime(item.createdAt, locale, zone)}
                    </time>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}

      {page && (page.nextCursor || filter.cursor) ? (
        <nav className={styles.more} aria-label={tp('label')}>
          {filter.cursor ? (
            <Link href={href({ scope: filter.scope })} prefetch={false} className="link-alone">
              {t('newest')}
            </Link>
          ) : null}
          {page.nextCursor ? (
            <Link href={href({ scope: filter.scope, cursor: page.nextCursor })} prefetch={false}>
              {t('loadMore')}
            </Link>
          ) : null}
        </nav>
      ) : null}

      <p className={styles.settings}>
        <a href={accountUrl(locale, '/notifications')} className="link-alone">
          {t('settingsLink')}
        </a>
      </p>
    </div>
  );
}
