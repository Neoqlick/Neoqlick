import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { ActionForm, FormInput } from '@/components/app/ActionForm';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveCruisingLocale } from '@/i18n/locale';
import { completionApp, completionDestination, completionTarget } from '@/lib/account-complete';
import { getAccountProfile } from '@/lib/api/auth';
import { requireUser, safeNextPath } from '@/lib/auth/session';
import { firstParam } from '@/lib/format';
import { completeAction } from './actions';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ app?: string | string[]; next?: string | string[] }>;
};

/**
 * Asks only for what the account lacks (its date of birth, a username valid in every app), which
 * accounts made by the seed, by an admin or before the shared profile may be missing (architecture
 * 5.5). Reached from an app's entry (`?app=`) or from single sign-on's authorize step (`?next=`).
 */
export default async function CompletePage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const query = await searchParams;
  const t = await getTranslations({ locale, namespace: 'AccountSite.complete' });
  const tr = await getTranslations({ locale, namespace: 'Register' });
  const tc = await getTranslations({ locale, namespace: 'Common' });

  const app = completionApp(firstParam(query.app));
  const next = safeNextPath(firstParam(query.next), locale);
  // Signing in again keeps where the person was going.
  const back = new URLSearchParams({ ...(app ? { app } : {}), ...(next ? { next } : {}) });
  await requireUser(locale, `/${locale}/account/complete${back.size > 0 ? `?${back}` : ''}`);
  const profile = await getAccountProfile();
  // Nothing missing (finished in another tab): straight on.
  if (profile.missing.length === 0) {
    redirect(completionDestination(locale, completionTarget(locale, app, next)));
  }

  return (
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />
      <section className={styles.panel}>
        <ActionForm action={completeAction} className={`${styles.form} ${styles.formNarrow}`}>
          <input type="hidden" name="locale" value={locale} />
          {app ? <input type="hidden" name="app" value={app} /> : null}
          {next ? <input type="hidden" name="next" value={next} /> : null}
          {profile.missing.includes('username') ? (
            <FormInput
              name="username"
              label={tr('username')}
              hint={tr('usernameHint')}
              autoComplete="nickname"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={21}
              required
            />
          ) : null}
          {profile.missing.includes('birthDate') ? (
            <FormInput
              name="birthDate"
              type="date"
              label={tr('birthDate')}
              hint={tr('birthDateHint')}
              autoComplete="bday"
              required
            />
          ) : null}
          <div className={styles.actions}>
            <SubmitButton pendingLabel={tc('saving')}>{t('submit')}</SubmitButton>
          </div>
        </ActionForm>
      </section>
    </div>
  );
}
