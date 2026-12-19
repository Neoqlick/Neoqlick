import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ActionForm } from '@/components/app/ActionForm';
import { NotificationsCentre } from '@/components/notifications/NotificationsCentre';
import styles from '@/components/cruising/Cruising.module.css';
import { MemberName } from '@/components/cruising/MemberName';
import { SubmitButton } from '@/components/ui/SubmitButton';
import card from '@/components/cruising/CruisingCard.module.css';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { getCruisingStatus } from '@/lib/api/cruising';
import { getCruisingVisits, listCruisingWinks } from '@/lib/api/cruising-notifications';
import { getUnreadCounts } from '@/lib/api/notifications';
import { requireUser } from '@/lib/auth/session';
import { meHref } from '@/lib/cruising-profile';
import {
  notificationView,
  NOTIFICATIONS_HREF,
  type NotificationView,
} from '@/lib/cruising-notifications';
import { parseCentreFilter } from '@/lib/notifications';
import { firstParam, formatDateTime } from '@/lib/format';
import adult from '@/components/adult/adult.module.css';
import { Tabs } from '@/components/ui/Tabs';
import { startConversationAction } from '../actions';
import { CruisingGate } from '../Gate';
import { winkAction } from '../notifications-actions';
import { MemberLink } from '@/components/cruising/MemberLink';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Cruising's page of the shared notification centre (what happened in the last 30 days, with
 * links), with the winks I received and my visitors in their own views.
 */
export default async function CruisingNotificationsPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const search = await searchParams;
  const view = notificationView(firstParam(search.view));
  await requireUser(locale, `/${locale}/cruising/notifications`);
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Cruising.notifications' });
  const tc = await getTranslations({ locale, namespace: 'Notifications' });
  const unread = await getUnreadCounts()
    .then((counts) => counts.apps.CRUISING)
    .catch(() => 0);

  const tabs: { key: NotificationView; label: string; href: string }[] = [
    {
      key: 'all',
      label: unread > 0 ? t('tabAllUnread', { count: unread }) : t('tabAll'),
      href: NOTIFICATIONS_HREF,
    },
    { key: 'winks', label: t('tabWinks'), href: `${NOTIFICATIONS_HREF}?view=winks` },
    { key: 'visitors', label: t('tabVisitors'), href: `${NOTIFICATIONS_HREF}?view=visitors` },
  ];

  return (
    <Page width="narrow" className={adult.flow}>
      <h1 className={adult.pageTitle}>{tc('title')}</h1>
      <p className={adult.muted}>{tc('lead')}</p>
      <Tabs
        variant="pills"
        label={t('viewsLabel')}
        className={styles.notificationTabs}
        items={tabs.map((tab) => ({
          key: tab.key,
          href: tab.href,
          label: tab.label,
          current: tab.key === view,
        }))}
      />
      {view === 'winks' ? (
        <WinksView locale={locale} hasNickname={!!status.profile?.nickname} />
      ) : view === 'visitors' ? (
        <VisitorsView locale={locale} />
      ) : (
        <NotificationsCentre
          app="cruising"
          locale={locale}
          filter={parseCentreFilter(search)}
          withHeading={false}
        />
      )}
    </Page>
  );
}

async function WinksView({ locale, hasNickname }: { locale: AppLocale; hasNickname: boolean }) {
  const t = await getTranslations({ locale, namespace: 'Cruising.winks' });
  const tm = await getTranslations({ locale, namespace: 'Cruising.members' });
  const winks = await listCruisingWinks().catch(() => []);
  return (
    <section aria-labelledby="winks-title">
      <h2 id="winks-title" className={adult.sectionTitle}>
        {t('title')}
      </h2>
      <p className={adult.muted}>{t('lead')}</p>
      {winks.length === 0 ? (
        <p>{t('empty')}</p>
      ) : (
        <ul className={styles.notificationList}>
          {winks.map((wink) => (
            <li key={wink.nickname} className={`${card.card} ${styles.notificationItem}`}>
              <span>
                <MemberName locale={locale} member={{ ...wink, coverId: null }}>
                  <MemberLink nickname={wink.nickname} className={adult.inlineLink}>
                    {wink.nickname}
                  </MemberLink>
                </MemberName>{' '}
                <time dateTime={wink.at} className={adult.muted}>
                  {formatDateTime(wink.at, locale)}
                </time>
              </span>
              {hasNickname ? (
                <span className={styles.profileActions}>
                  {wink.mutual ? (
                    <span className={adult.muted}>{t('mutual')}</span>
                  ) : (
                    <ActionForm action={winkAction.bind(null, locale, wink.nickname)}>
                      <SubmitButton variant="secondary" size="sm" pendingLabel={t('sending')}>
                        {t('winkBack')}
                      </SubmitButton>
                    </ActionForm>
                  )}
                  <ActionForm action={startConversationAction.bind(null, locale, wink.nickname)}>
                    <SubmitButton size="sm" pendingLabel={tm('opening')}>
                      {tm('message')}
                    </SubmitButton>
                  </ActionForm>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function VisitorsView({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Cruising.visits' });
  const visits = await getCruisingVisits().catch(() => ({ showVisits: false, items: [] }));
  return (
    <section aria-labelledby="visitors-title">
      <h2 id="visitors-title" className={adult.sectionTitle}>
        {t('title')}
      </h2>
      {!visits.showVisits ? (
        <p>
          {t('off')}{' '}
          <Link href={meHref('notifications', 'me-visits')} className={adult.inlineLink}>
            {t('turnOn')}
          </Link>
        </p>
      ) : visits.items.length === 0 ? (
        <p>{t('empty')}</p>
      ) : (
        <>
          <p className={adult.muted}>{t('lead')}</p>
          <ul className={styles.notificationList}>
            {visits.items.map((visitor) => (
              <li key={visitor.nickname} className={`${card.card} ${styles.notificationItem}`}>
                <MemberName locale={locale} member={{ ...visitor, coverId: null }}>
                  <MemberLink nickname={visitor.nickname} className={adult.inlineLink}>
                    {visitor.nickname}
                  </MemberLink>
                </MemberName>
                <time dateTime={visitor.at} className={adult.muted}>
                  {formatDateTime(visitor.at, locale)}
                </time>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
