import type { Metadata } from 'next';
import adult from '@/components/adult/adult.module.css';
import { NotificationsCentre } from '@/components/notifications/NotificationsCentre';
import { resolveCruisingLocale } from '@/i18n/locale';
import { requireUser } from '@/lib/auth/session';
import { parseCentreFilter } from '@/lib/notifications';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Swipe's page of the shared notification centre: this app's entries, or every app's. */
export default async function SwipeNotificationsPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/notifications`);
  return (
    <Page width="narrow" className={adult.flow}>
      <NotificationsCentre
        app="swipe"
        locale={locale}
        filter={parseCentreFilter(await searchParams)}
      />
    </Page>
  );
}
