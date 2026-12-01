import { getTranslations } from 'next-intl/server';
import { PrivateProfileSection, PublicProfileSection } from '@/components/account/AccountSections';
import { YourProfilesSection } from '@/components/account/YourProfiles';
import { PageHeader } from '@/components/app/PageHeader';
import { ThemeChoice } from '@/components/layout/ThemeChoice';
import styles from '@/components/app/app.module.css';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountApps, getAccountProfile } from '@/lib/api/auth';
import { requireUser } from '@/lib/auth/session';

/**
 * What others see first (photo, username, gender, country, age), the person's profile in each app,
 * then what is private (real name, language of the emails, theme). Each form saves on its own.
 */
export default async function AccountProfilePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  const user = await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });
  const tt = await getTranslations({ locale, namespace: 'Theme' });
  const [profile, { items: apps }] = await Promise.all([getAccountProfile(), accountApps()]);

  return (
    <div className={styles.stack}>
      <PageHeader title={t('nav.profile')} lead={t('profile.lead')} />
      <PublicProfileSection locale={locale} user={user} profile={profile} />
      <YourProfilesSection locale={locale} username={profile.username} apps={apps} />
      <PrivateProfileSection locale={locale} user={user} />
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{tt('title')}</h2>
        <p className={styles.muted}>{tt('body')}</p>
        <ThemeChoice locale={locale} />
      </section>
    </div>
  );
}
