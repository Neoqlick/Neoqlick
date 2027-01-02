import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import adult from '@/components/adult/adult.module.css';
import styles from '@/components/cruising/CruisingCommunity.module.css';
import { MemberLink } from '@/components/cruising/MemberLink';
import { MemberName } from '@/components/cruising/MemberName';
import { PagedLinks } from '@/components/cruising/PagedLinks';
import { Page } from '@/components/ui/Page';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCruisingStatus } from '@/lib/api/cruising';
import { listCruisingAttendeesPage } from '@/lib/api/cruising-community';
import { isApiError } from '@/lib/api/errors';
import { cleanCursor } from '@/lib/api/paging';
import { requireUser } from '@/lib/auth/session';
import { MEETUPS_HREF, meetupPeopleHref, pagedHref } from '@/lib/cruising-community';
import { CruisingGate } from '../../Gate';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PageProps = {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
};

/** Everyone going to a meetup who may be named, a page at a time (its card shows the first ones). */
export default async function CruisingMeetupPeoplePage({ params, searchParams }: PageProps) {
  const { locale: rawLocale, id } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  if (!UUID.test(id)) notFound();
  const after = cleanCursor((await searchParams).after);
  await requireUser(locale, `/${locale}${meetupPeopleHref(id)}`);
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Cruising.meetups' });
  const page = await listCruisingAttendeesPage(id, after).catch((error: unknown) => {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  });
  if (!page) notFound();
  const base = meetupPeopleHref(id);

  return (
    <Page width="default" className={adult.flow}>
      <h1 className={adult.pageTitle}>{t('allGoingTitle')}</h1>
      <p>
        <Link href={MEETUPS_HREF} className={adult.inlineLink}>
          {t('pageTitle')}
        </Link>
      </p>
      {page.items.length > 0 ? (
        <ul className={styles.names} aria-label={t('attendeesLabel')}>
          {page.items.map((attendee) => (
            <li key={attendee.nickname}>
              <MemberName locale={locale} member={{ ...attendee, coverId: null }}>
                <MemberLink
                  nickname={attendee.nickname}
                  className={`${adult.inlineLink} link-alone`}
                >
                  {attendee.nickname}
                </MemberLink>
              </MemberName>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('noneNamed')}</p>
      )}
      <PagedLinks
        locale={locale}
        nextHref={page.nextCursor ? pagedHref(base, { after: page.nextCursor }) : null}
        firstHref={after ? base : null}
      />
    </Page>
  );
}
