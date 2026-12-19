import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ActionForm, FormInput } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { Logo } from '@/components/brand/Logo';
import { Alert } from '@/components/ui/Alert';
import { Card } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { firstParam } from '@/lib/format';
import { pageMetadata } from '@/lib/seo';
import { resetPasswordAction } from './actions';
import { Page } from '@/components/ui/Page';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string | string[]; welcome?: string | string[] }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'ResetPassword' });
  return pageMetadata({ locale, path: '/reset-password', title: t('metaTitle'), noindex: true });
}

/**
 * Landing page of the link in the reset email, and of the one in the welcome email of an account an
 * admin created (`welcome=1`, worded as choosing a first password). The token is only checked when
 * the form is sent.
 */
export default async function ResetPasswordPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'ResetPassword' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const query = await searchParams;
  const token = firstParam(query.token);
  const welcome = firstParam(query.welcome) === '1';

  return (
    <main className={styles.login}>
      <Page width="card" className={styles.loginCard}>
        <Logo href="/" label={tc('homeLabel')} />
        <Card bordered>
          <h1 className={styles.title}>{welcome ? t('welcomeTitle') : t('title')}</h1>
          {token ? (
            <>
              <p className={styles.muted}>{welcome ? t('welcomeSubtitle') : t('subtitle')}</p>
              <ActionForm action={resetPasswordAction} className={styles.form}>
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="token" value={token} />
                {welcome && <input type="hidden" name="welcome" value="1" />}
                <FormInput
                  name="newPassword"
                  type="password"
                  label={t('newPassword')}
                  hint={t('newPasswordHint')}
                  autoComplete="new-password"
                  required
                />
                <FormInput
                  name="confirmPassword"
                  type="password"
                  label={t('confirmPassword')}
                  autoComplete="new-password"
                  required
                />
                <SubmitButton pendingLabel={t('submitting')}>
                  {welcome ? t('welcomeSubmit') : t('submit')}
                </SubmitButton>
              </ActionForm>
            </>
          ) : (
            <Alert tone="error">{welcome ? t('welcomeInvalidLink') : t('invalidLink')}</Alert>
          )}
          <p>
            <Link href="/forgot-password">{t('requestNew')}</Link>
          </p>
        </Card>
      </Page>
    </main>
  );
}
