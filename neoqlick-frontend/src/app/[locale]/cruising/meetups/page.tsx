import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import styles from '@/components/cruising/CruisingCommunity.module.css';
import { MeetupCard } from '@/components/cruising/MeetupCard';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCruisingStatus } from '@/lib/api/cruising';
import { listCruisingMeetupsPage } from '@/lib/api/cruising-community';
import { cleanCursor } from '@/lib/api/paging';
import { requireUser } from '@/lib/auth/session';
import { MEETUPS_HREF, pagedHref, TRIPS_HREF } from '@/lib/cruising-community';
import adult from '@/components/adult/adult.module.css';
import { PagedLinks } from '@/components/cruising/PagedLinks';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { CruisingGate } from '../Gate';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
};

/**
 * Upcoming meetups at my favourite spots, in my country and my trips' countries,
 * and the ones I host or go to.
 */
export default async function CruisingMeetupsPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const after = cleanCursor((await searchParams).after);
  await requireUser(locale, `/${locale}/cruising/meetups`);
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Cruising.meetups' });
  const { items: meetups, nextCursor } = await listCruisingMeetupsPage({}, after);
  const canAct = status.allowed && status.profile !== null;

  return (
    <Page width="default" className={adult.flow}>
      <h1 className={adult.pageTitle}>{t('pageTitle')}</h1>
      <p className={adult.muted}>{t('pageLead')}</p>
      <p>
        <Link href="/cruising/favorites" className={adult.inlineLink}>
          {t('favoritesLink')}
        </Link>
        {' · '}
        <Link href={TRIPS_HREF} className={adult.inlineLink}>
          {t('tripsLink')}
        </Link>
      </p>
      {meetups.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t('emptyBody')}
          action={<Button href="/cruising/map">{t('emptyAction')}</Button>}
        />
      ) : (
        <ul className={styles.list}>
          {meetups.map((meetup) => (
            <li key={meetup.id}>
              <MeetupCard
                locale={locale}
                meetup={meetup}
                canAct={canAct}
                showSpot
                headingLevel="h3"
              />
            </li>
          ))}
        </ul>
      )}
      <PagedLinks
        locale={locale}
        nextHref={nextCursor ? pagedHref(MEETUPS_HREF, { after: nextCursor }) : null}
        firstHref={after ? MEETUPS_HREF : null}
      />
    </Page>
  );
}
