import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AdultQuarantineList } from '@/components/adult/AdultQuarantineList';
import { AdultVerificationQueue } from '@/components/adult/AdultVerificationQueue';
import appStyles from '@/components/app/app.module.css';
import { PageHeader } from '@/components/app/PageHeader';
import { resolveLocale } from '@/i18n/locale';

type PageProps = { params: Promise<{ locale: string }> };

/** Behind the admin: nothing here for search engines. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** The 18+ apps' shared safety: the verification queue and the held and quarantined photos. */
export default async function AdminAdultPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'AdminAdult.page' });
  return (
    <div className={appStyles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />
      <AdultVerificationQueue locale={locale} />
      <AdultQuarantineList locale={locale} />
    </div>
  );
}
