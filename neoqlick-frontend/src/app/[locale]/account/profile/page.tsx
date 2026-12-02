import { getTranslations } from 'next-intl/server';
import { PrivateProfileSection, PublicProfileSection } from '@/components/account/AccountSections';
import { YourProfilesSection } from '@/components/account/YourProfiles';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountApps, getAccountProfile } from '@/lib/api/auth';
import { requireUser } from '@/lib/auth/session';

/**
 * What others see first (username, gender, country, age), the person's profile in each app, then
 * what is private (photo, real name, language of the emails). Each form saves on its own.
 */
export default async function AccountProfilePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  const user = await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });
  // The list of apps is an extra: without it the rest of the page still works.
  const [profile, apps] = await Promise.all([
    getAccountProfile(),
    accountApps()
      .then(({ items }) => items)
      .catch(() => null),
  ]);

  return (
    <div className={styles.stack}>
      <PageHeader title={t('nav.profile')} lead={t('profile.lead')} />
      <PublicProfileSection locale={locale} user={user} profile={profile} />
      {apps ? (
        <YourProfilesSection locale={locale} username={profile.username} apps={apps} />
      ) : null}
      <PrivateProfileSection locale={locale} user={user} />
    </div>
  );
}
